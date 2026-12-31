"""Panda Grand Hotel Menu. Run one worker per data directory."""

import asyncio
import hashlib
import hmac
import json
import os
import re
import secrets
import smtplib
import sqlite3
import ssl
import threading
import time
from collections import defaultdict
from contextlib import contextmanager, asynccontextmanager, ExitStack
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from email.message import EmailMessage
from pathlib import Path
from typing import Literal, Optional

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field

from . import guest_payload, lifecycle, meal_mail, pantry, quotes, storage, tables
from .bundle import download_archive
from .operations import Operations, local_control
from .paths import ROOT
from .rate_limits import Limits, RateLimited
from .seed import seed

PASSWORD = os.getenv("MENU_PASSWORD", "")
ORIGIN = os.getenv("MENU_ORIGIN", "").rstrip("/")
DEMO = os.getenv("MENU_DEMO") == "1" and not PASSWORD
DATA = Path(os.getenv("MENU_DATA", ROOT / "data" / ("demo" if DEMO else "live"))).resolve()
MAIL = all(os.getenv(k) for k in ("SMTP_HOST", "SMTP_USER", "SMTP_PASSWORD", "MAIL_TO"))
CDN_SWITCH = Path("/etc/menu/cdn.enabled")
COOKIE = "menu_demo" if DEMO else "__Host-menu"
# Vite emits content-hashed files. Never apply this policy to HTML or API responses.
VERSIONED_ASSET = re.compile(r"/assets/[\w.-]+-[A-Za-z0-9_-]{8}\.(?:js|css|ico)")
limits = Limits(enabled=not DEMO)


def check(ok, message, status=400):
    if not ok:
        raise HTTPException(status, message)


def digest(s):
    return hashlib.sha256(s.encode()).hexdigest()


@contextmanager
def db(write=False):
    conn = sqlite3.connect(DATA / "menu.db", timeout=5)
    conn.row_factory = sqlite3.Row
    try:
        with conn:
            conn.execute("BEGIN IMMEDIATE" if write else "BEGIN")
            yield conn
    finally:
        conn.close()


def init():
    managed_only = not PASSWORD and os.getenv("MENU_CONTROL_SOCKET")
    if not DEMO and (not ORIGIN.startswith("https://") or not (managed_only or len(PASSWORD) >= 12)):
        raise RuntimeError(
            "Set HTTPS MENU_ORIGIN and MENU_PASSWORD (12+ characters) or MENU_CONTROL_SOCKET."
        )
    DATA.mkdir(mode=0o700, parents=True, exist_ok=True)
    (DATA / "pictures").mkdir(exist_ok=True)
    with db(True) as c:
        c.executescript(
            """
        CREATE TABLE IF NOT EXISTS categories(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE);
        CREATE TABLE IF NOT EXISTS dishes(id INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS ingredients(id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL, normalized TEXT UNIQUE NOT NULL, unit TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS meals(id INTEGER PRIMARY KEY, token TEXT UNIQUE, title TEXT,
          starts TEXT, guests INTEGER, opened INTEGER DEFAULT 1, plan TEXT, shopping TEXT DEFAULT '[]');
        CREATE TABLE IF NOT EXISTS orders(id INTEGER PRIMARY KEY, meal INTEGER, proof TEXT,
          name TEXT, note TEXT, items TEXT, updated INTEGER, UNIQUE(meal,proof));
        CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY, expires INTEGER);
        CREATE TABLE IF NOT EXISTS quotes(id INTEGER PRIMARY KEY AUTOINCREMENT,
          text TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1);
        """
        )
        if c.execute("PRAGMA user_version").fetchone()[0] == 0:
            seed(c)
            if not DEMO:
                c.execute("DELETE FROM meals")
            c.execute("PRAGMA user_version=1")
        if c.execute("PRAGMA user_version").fetchone()[0] == 1:
            pantry.migrate(c)
            c.execute("PRAGMA user_version=2")
        if c.execute("PRAGMA user_version").fetchone()[0] == 2:
            quotes.migrate(c)
            c.execute("PRAGMA user_version=3")
        if c.execute("PRAGMA user_version").fetchone()[0] == 3:
            quotes.retire_old_default(c)
            c.execute("PRAGMA user_version=4")
        if c.execute("PRAGMA user_version").fetchone()[0] == 4:
            tables.migrate(c)
            c.execute("PRAGMA user_version=5")
        # The v5 mail migration may already query the current participants.
        if c.execute("PRAGMA user_version").fetchone()[0] < 8:
            if not c.in_transaction:
                c.execute("BEGIN IMMEDIATE")
            if not any(r["name"] == "last_seen" for r in c.execute("PRAGMA table_info(participants)")):
                c.execute("ALTER TABLE participants ADD COLUMN last_seen INTEGER NOT NULL DEFAULT 0")
        if c.execute("PRAGMA user_version").fetchone()[0] == 5:
            # executescript may have committed the original BEGIN before running DDL.
            if not c.in_transaction:
                c.execute("BEGIN IMMEDIATE")
            meal_mail.migrate(c)
            c.execute("PRAGMA user_version=6")
        if c.execute("PRAGMA user_version").fetchone()[0] == 6:
            if not c.in_transaction:
                c.execute("BEGIN IMMEDIATE")
            lifecycle.migrate(c)
            c.execute("PRAGMA user_version=7")
        if c.execute("PRAGMA user_version").fetchone()[0] == 7:
            c.execute("PRAGMA user_version=8")
        if c.execute("PRAGMA user_version").fetchone()[0] == 8:
            if not c.in_transaction:
                c.execute("BEGIN IMMEDIATE")
            if not any(r["name"] == "excluded" for r in c.execute("PRAGMA table_info(meals)")):
                c.execute("ALTER TABLE meals ADD COLUMN excluded TEXT NOT NULL DEFAULT '[]'")
                # Freeze past decisions once. Future requests for new dishes are automatic.
                for row in c.execute("SELECT id,plan FROM meals WHERE plan IS NOT NULL"):
                    saved = {dish["id"] for dish in json.loads(row["plan"] or "[]")}
                    if saved:
                        excluded = list(requested_dishes(c, row["id"]).keys() - saved)
                        c.execute("UPDATE meals SET excluded=? WHERE id=?", (json.dumps(excluded), row["id"]))
            c.execute("PRAGMA user_version=9")


def deliver(row):
    msg = EmailMessage()
    msg["From"] = os.getenv("MAIL_FROM") or os.environ["SMTP_USER"]
    msg["To"] = os.environ["MAIL_TO"]
    title = " ".join(row["title"].splitlines())
    msg["Subject"] = f"熊猫大酒楼 · {title} · 点菜汇总 #{row['meal']}"
    msg.set_content(meal_mail.summary(row, ORIGIN))
    with smtplib.SMTP_SSL(
        os.environ["SMTP_HOST"],
        int(os.getenv("SMTP_PORT", "465")),
        context=ssl.create_default_context(),
        timeout=12,
    ) as smtp:
        smtp.login(os.environ["SMTP_USER"], os.environ["SMTP_PASSWORD"])
        smtp.send_message(msg)


def mail_tick():
    if not MAIL:
        return
    with db() as c:
        job = meal_mail.pending(c)
    if not job:
        return
    try:
        if job["orders"] and meal_mail.prepare(job):
            deliver(job)
        success = True
    except Exception:
        success = False
    with db(True) as c:
        meal_mail.complete(c, job, success)


def worker(stop):
    while not stop.wait(2):
        try:
            mail_tick()
        except sqlite3.Error:
            continue


def cleanup_meals():
    changed = []
    with db(True) as c:
        stamp = lifecycle.now()
        rows = c.execute("""SELECT id,starts,created_by,created_at,last_activity_at
                            FROM meals WHERE opened=1""").fetchall()
        for m in rows:
            end = lifecycle.deadline(m)
            if end is None or end > stamp:
                continue
            meal = m["id"]
            if lifecycle.disposable(c, m):
                lifecycle.remove(c, meal)
            else:
                c.execute("UPDATE meals SET opened=0 WHERE id=?", (meal,))
                tables.record_change(c, meal, "closed")
            changed.append(meal)
    return changed


async def hourly_cleanup():
    while True:
        await asyncio.sleep(lifecycle.HOUR)
        try:
            for meal in await asyncio.to_thread(cleanup_meals):
                streams.wake(meal)
        except sqlite3.Error:
            # Deadlines are still enforced on reads and writes. Retry on the next sweep.
            continue


@asynccontextmanager
async def lifespan(_):
    init()
    cleanup_meals()
    stop = threading.Event()
    ops = Operations(DATA, business_data, ORIGIN)
    app.state.ops = ops
    ops.request_snapshot()
    with ExitStack() as stack:
        path = os.getenv("MENU_CONTROL_SOCKET")
        if path:
            stack.enter_context(local_control(path, ops))
        if MAIL:
            threading.Thread(target=worker, args=(stop,), daemon=True).start()
        if ops.store:
            threading.Thread(target=ops.scheduler, args=(stop,), daemon=True).start()
        cleanup = asyncio.create_task(hourly_cleanup())
        try:
            yield
        finally:
            stop.set()
            cleanup.cancel()
            await asyncio.gather(cleanup, return_exceptions=True)


streams = tables.Streams()
app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


@app.exception_handler(RateLimited)
async def rate_limited(request: Request, error: RateLimited):
    return error.response()


@app.middleware("http")
async def protect(request: Request, call_next):
    if DEMO and request.url.hostname not in ("localhost", "127.0.0.1", "testserver"):
        return Response(status_code=403)
    ops = request.app.state.ops
    ip = request.state.ip = request.client.host if request.client else ""
    if not ops.allowed(ip):
        message = "菜单维护中，请稍后再来。" if ops.mode == "maintenance" else "菜单已下线。"
        headers = {"Cache-Control": "no-store"}
        if request.url.path.startswith("/api/"):
            return JSONResponse({"detail": message}, status_code=503, headers=headers)
        return Response(message, status_code=503, media_type="text/plain", headers=headers)
    if request.method not in ("GET", "HEAD"):
        origin = request.headers.get("origin")
        allowed = (
            (
                "http://localhost:5173",
                "http://127.0.0.1:5173",
                "http://127.0.0.1:8787",
                "http://localhost:8787",
                "http://testserver",
            )
            if DEMO
            else (ORIGIN,)
        )
        if origin not in allowed or request.headers.get("x-menu") != "1":
            return Response(status_code=403)
        cap = storage.LIMIT if request.url.path.startswith("/api/admin/images/") else 65536
        size = request.headers.get("content-length", "0")
        if "transfer-encoding" in request.headers or not size.isdigit() or int(size) > cap:
            return Response(status_code=413)
    path = request.url.path
    visitor_cookie = "menu_visit" if DEMO else "__Host-menu-visit"
    new_visitor = False
    if path == "/" or path.startswith("/i/") or (
        request.method == "POST" and path.startswith(("/api/orders", "/api/tables",
                                                     "/api/receipt-meals", "/api/visit"))
    ):
        visitor = request.cookies.get(visitor_cookie, "")
        new_visitor = not re.fullmatch("[0-9a-f]{32}", visitor)
        request.state.visitor = secrets.token_hex(16) if new_visitor else visitor
    try:
        if path.startswith(("/api/", "/i/")) or path == "/":
            limits.take(("burst", ip, 120, 1), ("traffic", ip, 400, 10))
        resp = await call_next(request)
    except RateLimited as error:
        resp = error.response()
    if new_visitor:
        resp.set_cookie(visitor_cookie, request.state.visitor, max_age=30 * 86400,
                        secure=not DEMO, httponly=True, samesite="lax")
    if resp.status_code < 300 and hasattr(request.state, "changed_room"):
        streams.wake(request.state.changed_room)
    if resp.status_code < 300 and hasattr(request.state, "stomp"):
        streams.stomp(*request.state.stomp)
    if (request.method in ("POST", "DELETE") and 200 <= resp.status_code < 300
            and re.fullmatch(r"/api/admin/(categories|dishes|availability|ingredients|quotes)/[0-9]+",
                             request.url.path)):
        ops.request_snapshot()
    resp.headers["Referrer-Policy"] = "no-referrer"
    resp.headers["X-Content-Type-Options"] = "nosniff"
    resp.headers["X-Frame-Options"] = "DENY"
    if request.url.path.startswith("/api"):
        resp.headers["Cache-Control"] = "no-store"
    elif resp.status_code in (200, 304) and VERSIONED_ASSET.fullmatch(request.url.path):
        resp.headers["Cache-Control"] = "public, max-age=31536000, immutable"
    return resp


class Model(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, allow_inf_nan=False)


class Ingredient(Model):
    id: Optional[int] = Field(None, gt=0)
    name: str = Field(min_length=1, max_length=32)
    amount: Optional[float] = Field(None, gt=0, le=100000)
    unit: str = Field("", max_length=10)


class Option(Model):
    name: str = Field(min_length=1, max_length=20)
    kind: Literal["one", "many", "text"]
    values: list[str] = Field(default_factory=list, max_length=20)
    required: bool = False


class Named(Model):
    name: str = Field(min_length=1, max_length=32)


class Dish(Named):
    category: int
    intro: str = Field("", max_length=100)
    memo: str = Field("", max_length=500)
    art: int = Field(0, ge=0, le=12)
    image: str = ""
    active: bool = True
    featured: bool = False
    ingredients: list[Ingredient] = Field(default_factory=list, max_length=50)
    options: list[Option] = Field(default_factory=list, max_length=10)


class Meal(Model):
    title: str = Field(min_length=1, max_length=36)
    starts: str = ""
    guests: int = Field(0, ge=0, le=tables.MAX_GUESTS)
    opened: bool = True


class Pick(Model):
    id: int
    answers: dict[str, list[str]] = {}


class Order(Model):
    proof: str = Field(pattern="^[a-f0-9]{64}$")
    name: str = Field("", max_length=24)
    note: str = Field("", max_length=300)
    items: list[Pick] = Field(min_length=1, max_length=50)


def by_id(c, table, ident):
    row = c.execute(f"SELECT * FROM {table} WHERE id=?", (ident,)).fetchone()
    check(row, "记录不存在", 404)
    return row


def menu(c, admin=False, urls=True):
    dishes = []
    for row in c.execute("SELECT * FROM dishes ORDER BY id"):
        dish = json.loads(row["data"])
        if not admin:
            if not dish["active"]:
                continue
            dish.pop("memo", None)
        dish["id"] = row["id"]
        if urls:
            dish["url"] = storage.url(dish["image"])
        dishes.append(dish)
    return dict(
        categories=[dict(x) for x in c.execute("SELECT * FROM categories ORDER BY id")],
        dishes=dishes,
    )


def meal_by_token(c, token, request):
    row = c.execute(
        "SELECT * FROM meals WHERE token=? AND (token!='demo' OR ?)", (token, DEMO)
    ).fetchone()
    if not row:
        limits.take(("bad-invite", request.state.ip, 40, 60), reason="无效邀请过多")
        raise HTTPException(404, "这桌已失效，请向主人索取新链接")
    return lifecycle.effective(row)


@app.get("/api/menu")
def guest_menu(request: Request, token: str = ""):
    return guest_payload.respond(browse(token, request), request.headers.get("if-none-match"))


def browse(token: str, request: Request):
    with db() as c:
        m = meal_by_token(c, token, request) if token else None
        data = menu(c)
        active_quotes = quotes.list_active(c)
        if not token:
            return dict(**data, quotes=active_quotes, meal=None, counts=[], total=0)
        table = tables.summary(c, m)
        return dict(**data, quotes=active_quotes, meal=dict(**table["meal"], token=token),
                    counts=table["counts"], total=table["total"],
                    participants=table["participants"], ready=table["ready"])


def snapshot(dish, pick):
    check(dish["active"], "有菜品已下架，请刷新菜单")
    check(set(pick.answers) <= {opt["name"] for opt in dish["options"]}, "选项有变，请重新选菜")
    choices, selections = [], []
    for opt in dish["options"]:
        values = pick.answers.get(opt["name"], [])
        check(not opt["required"] or values, "请选择" + opt["name"])
        check(
            len(set(values)) == len(values) and (opt["kind"] == "many" or len(values) <= 1),
            "选项数量错误",
        )
        for v in values:
            check(
                0 < len(v) <= 120 and (opt["kind"] == "text" or v in opt["values"]),
                "选项已更新，请重新选择",
            )
        if values:
            choices.append(opt["name"] + "：" + "、".join(values))
            selections.append(dict(name=opt["name"], kind=opt["kind"], values=values))
    return dict(id=pick.id, name=dish["name"], choices=choices, selections=selections,
                ingredients=dish["ingredients"])


def order_items(c, picks: list[Pick]):
    check(len({p.id for p in picks}) == len(picks), "同道菜只能选择一次")
    return [snapshot(json.loads(by_id(c, "dishes", p.id)["data"]), p) for p in picks]


def record_order(c, meal_id, order: Order, items, proof, placed):
    return c.execute(
        "INSERT INTO orders(meal,proof,name,note,items,updated) VALUES (?,?,?,?,?,?)",
        (meal_id, proof, order.name, order.note, json.dumps(items), placed),
    ).lastrowid


class StartOrder(Order):
    editor: Optional[str] = Field(None, pattern="^[a-f0-9]{64}$")


@app.post("/api/orders")
def start_meal(order: StartOrder, request: Request):
    return create_table(order, request, True)


def create_table(order, request, ready):
    # No meal ID exists on a first submission. Serialize retries across all tables
    # and roll back the new meal with its order if any dish fails validation.
    proof = ("direct:" if ready else "table:") + digest(order.proof)
    with db(True) as c:
        past = c.execute(
            """SELECT o.id,m.token,m.title FROM orders o JOIN meals m ON o.meal=m.id
               WHERE o.proof=?""", (proof,)
        ).fetchone()
        if past:
            return dict(past, duplicate=True)

        items = order_items(c, order.items)
        limits.opening(request)
        placed = int(time.time())
        local = datetime.fromtimestamp(placed, timezone(timedelta(hours=8)))
        title = f"{local.month}月{local.day}日 {local:%H:%M}"
        token = secrets.token_urlsafe(24)
        meal_id = lifecycle.create(c, token, title, "", 0, True, "guest", bool(items or order.note))
        ident = record_order(c, meal_id, order, items, proof, placed)
        if order.editor:
            member = tables.join(c, meal_id, digest(order.editor), order.name, ident, ready)
            if not order.name:
                c.execute("UPDATE orders SET name=? WHERE id=?", (member["alias"], ident))
        if MAIL and items:
            meal_mail.schedule(c, meal_id, MAIL)
        tables.change(c, request, meal_id, "created")
        return dict(id=ident, duplicate=False, token=token, title=title)


@app.post("/api/orders/{token}")
def submit(token: str, order: Order, request: Request):
    proof = digest(order.proof)
    with db(True) as c:
        meal = meal_by_token(c, token, request)
        # A retry of an accepted order still succeeds after the chef closes the table.
        past = c.execute(
            "SELECT id FROM orders WHERE meal=? AND proof=?", (meal["id"], proof)
        ).fetchone()
        if past:
            return dict(id=past["id"], duplicate=True)
        check(meal["opened"], "这顿饭已经截止点菜", 409)
        tables.require_seat(c, meal["id"])
        items = order_items(c, order.items)
        limits.joining(request)
        ident = record_order(c, meal["id"], order, items, proof, int(time.time()))
        lifecycle.touch(c, meal["id"])
        if MAIL:
            meal_mail.schedule(c, meal["id"], MAIL)
        tables.change(c, request, meal["id"], "selection")
        return dict(id=ident, duplicate=False)


class Identity(Model):
    editor: str = Field(pattern="^[a-f0-9]{64}$")


class JoinTable(Identity):
    alias: str = Field("", max_length=24)


class OwnSelection(Identity):
    version: int = Field(ge=0)
    mutation: str = Field(pattern="^[a-f0-9]{64}$")
    alias: str = Field(min_length=1, max_length=24)
    note: str = Field("", max_length=300)
    items: list[Pick] = Field(max_length=50)
    ready: bool


class OpenTable(Order, Identity):
    items: list[Pick] = Field(max_length=50)


@app.post("/api/tables")
def open_table(order: OpenTable, request: Request):
    return create_table(order, request, False)


class ReceiptMeals(Model):
    tokens: list[str] = Field(min_length=1, max_length=80)


@app.post("/api/receipt-meals")
def receipt_meals(history: ReceiptMeals, request: Request):
    limits.take(("history", request.state.visitor, 40, 60))
    # One read for the local receipt list. Never join a table or return its orders.
    tokens = set(history.tokens)
    placeholders = ",".join("?" for _ in tokens)
    now = lifecycle.now()
    with db() as c:
        rows = c.execute(
            f"""SELECT token,title,starts,opened,created_by,created_at,last_activity_at FROM meals
                WHERE token IN ({placeholders}) AND (token!='demo' OR ?)""",
            (*tokens, DEMO),
        )
        return [
            dict(token=row["token"], title=row["title"],
                 state="closed" if not row["opened"] else
                       "open" if lifecycle.effective(row, now)["opened"] else "past")
            for row in rows
        ]


@app.get("/api/tables/{token}")
def table_summary(token: str, request: Request):
    with db() as c:
        return tables.summary(c, meal_by_token(c, token, request))


@app.get("/api/tables/{token}/events")
def table_events(token: str, request: Request):
    limits.take(("connect", request.state.ip, 180, 60))
    with db() as c:
        room = meal_by_token(c, token, request)["id"]
    return streams.response(request, room, lambda: table_summary(token, request))


def refresh_presence(c, request, member):
    if tables.touch(c, request, member) and MAIL and not member["ready"]:
        meal_mail.joined(c, member["meal"])


@app.post("/api/tables/{token}/presence")
def presence(token: str, request: Request, identity: Identity):
    limits.take(("presence", request.state.visitor, 30, 60))
    with db(True) as c:
        m = meal_by_token(c, token, request)
        member = tables.editor_row(c, m["id"], digest(identity.editor))
        check(member, "请先加入饭局", 403)
        check(m["opened"], "这顿饭已经截止点菜", 409)
        refresh_presence(c, request, member)
    return {"ok": True}


@app.post("/api/tables/{token}/leave")
def leave_table(token: str, request: Request, identity: Identity):
    limits.take(("presence", request.state.visitor, 30, 60))
    with db(True) as c:
        room = meal_by_token(c, token, request)["id"]
        member = tables.editor_row(c, room, digest(identity.editor))
        check(member, "请先加入饭局", 403)
        # Match idle expiry. Keep the editor, order and kitchen review intact.
        if member["last_seen"] > tables.cutoff():
            c.execute("UPDATE participants SET last_seen=0 WHERE id=?", (member["id"],))
            request.state.changed_room = room
    return {"ok": True}


@app.post("/api/tables/{token}/join")
def join_table(token: str, request: Request, identity: JoinTable):
    key = digest(identity.editor)
    with db(True) as c:
        m = meal_by_token(c, token, request)
        member = tables.editor_row(c, m["id"], key)
        if not member:
            check(m["opened"], "这顿饭已经截止点菜", 409)
            tables.require_seat(c, m["id"])
            limits.joining(request)
            member = tables.join(c, m["id"], key, identity.alias)
            if MAIL:
                meal_mail.joined(c, m["id"])
            tables.change(c, request, m["id"], "joined", actor=member["id"], alias=member["alias"])
        elif m["opened"]:
            refresh_presence(c, request, member)
        return tables.private(c, member)


@app.post("/api/tables/{token}/roach")
def stomp_roach(token: str, request: Request, identity: Identity):
    with db() as c:
        m = meal_by_token(c, token, request)
        member = tables.editor_row(c, m["id"], digest(identity.editor))
        check(member, "请先加入饭局", 403)
        check(m["opened"], "这顿饭已经截止点菜", 409)
        limits.take(("roach", member["id"], 1, 3))
        request.state.stomp = (m["id"], member["id"], member["alias"])
    return {"ok": True}


@app.post("/api/tables/{token}/selection")
def edit_selection(token: str, request: Request, edit: OwnSelection):
    check(not edit.ready or edit.items, "请先选择一道菜")
    with db(True) as c:
        m = meal_by_token(c, token, request)
        room = m["id"]
        member = tables.editor_row(c, room, digest(edit.editor))
        check(member, "请先加入饭局", 403)
        if member["mutation"] == edit.mutation:
            return tables.private(c, member)
        check(m["opened"], "这顿饭已经截止点菜", 409)
        check(member["version"] == edit.version, "另一页面已修改你的点菜单，请先读取最新选择", 409)
        order_id = member["order_id"]
        previous = by_id(c, "orders", order_id) if order_id else None
        old = {item["id"]: item for item in json.loads(previous["items"])} if previous else {}
        items = order_items(c, edit.items)
        limits.selection(member, edit)
        refresh_presence(c, request, member)
        added = [item for item in items if item["id"] not in old]
        now = int(time.time())
        if previous:
            c.execute("UPDATE orders SET name=?,note=?,items=?,updated=? WHERE id=?",
                      (edit.alias, edit.note, json.dumps(items), now, order_id))
        elif items or edit.note:
            order_id = c.execute("""INSERT INTO orders(meal,proof,name,note,items,updated)
                VALUES(?,?,?,?,?,?)""", (room, "shared:" + secrets.token_hex(32), edit.alias,
                                         edit.note, json.dumps(items), now)).lastrowid
        c.execute("""UPDATE participants SET order_id=?, alias=?, ready=?, ever_ready=max(ever_ready,?),
                     version=version+1, mutation=? WHERE id=?""",
                  (order_id, edit.alias, edit.ready, edit.ready, edit.mutation, member["id"]))
        changed = tables.selection_changed(old, items, previous, edit.note)
        if changed or (edit.ready and not member["ever_ready"]):
            lifecycle.touch(c, room)
        if MAIL and (changed or member["ready"] != edit.ready):
            meal_mail.schedule(c, room, MAIL, changed=changed, has_items=bool(items))
        event = dict(actor=member["id"], alias=edit.alias, version=edit.version + 1)
        if added:
            event["added"] = [i["id"] for i in added]
        tables.change(c, request, room, "ready" if edit.ready else "selection", **event)
        return tables.private(c, tables.editor_row(c, room, member["editor"]))


def logged_in(request):
    with db() as c:
        return bool(
            c.execute(
                "SELECT 1 FROM sessions WHERE hash=? AND expires>?",
                (digest(request.cookies.get(COOKIE, "")), time.time()),
            ).fetchone()
        )


def admin(request: Request):
    check(logged_in(request), "请登录管理后台", 401)


@app.get("/api/session")
def session(request: Request):
    return dict(admin=logged_in(request), demo=DEMO and not request.app.state.ops.managed)


class Login(BaseModel):
    password: str = Field(max_length=256)


@app.post("/api/login")
def login(data: Login, request: Request, response: Response):
    limits.take(("login", request.state.ip, 8, 60))
    ops = request.app.state.ops
    with ops.auth_lock:
        check(ops.verify(data.password, PASSWORD, DEMO), "密码错误", 401)
        sid = secrets.token_hex(32)
        with db(True) as c:
            c.execute("DELETE FROM sessions WHERE expires<=?", (time.time(),))
            c.execute("INSERT INTO sessions VALUES (?,?)", (digest(sid), time.time() + 86400))
    response.set_cookie(
        COOKIE, sid, max_age=86400, secure=not DEMO, httponly=True, samesite="strict"
    )
    return {"ok": True}


manage = APIRouter(prefix="/api/admin", dependencies=[Depends(admin)])


@manage.post("/logout")
def logout(request: Request, response: Response):
    with db(True) as c:
        c.execute("DELETE FROM sessions WHERE hash=?", (digest(request.cookies.get(COOKIE, "")),))
    response.delete_cookie(COOKIE, secure=not DEMO, httponly=True, samesite="strict")
    return {"ok": True}


@manage.get("/data")
def dashboard():
    with db() as c:
        return dict(**business_data(c, True), mail=MAIL, tos=bool(storage.client))


@manage.get("/meals/{ident}")
def read_meal(ident: int):
    with db() as c:
        meal = dict(by_id(c, "meals", ident))
        fill_meal(c, meal, True)
        return meal


def fill_meal(c, m, live):
    m.update(lifecycle.effective(m))
    m["revision"] = tables.state(c, m["id"])[0]
    m["participants"] = tables.present(c, m["id"]) if live else [dict(row) for row in c.execute(
        "SELECT alias,ready,order_id FROM participants WHERE meal=? ORDER BY id", (m["id"],)
    )]
    if not live:
        m.pop("token")
    m["excluded"] = json.loads(m["excluded"])
    m["plan"] = json.loads(m["plan"] or "[]")
    m["shopping"] = json.loads(m["shopping"])
    rows = c.execute(
        """SELECT id,name,note,items,updated FROM orders
        WHERE meal=? AND (items!='[]' OR coalesce(note,'')!='') ORDER BY id DESC""",
        (m["id"],),
    )
    m["orders"] = [dict(dict(r), items=json.loads(r["items"])) for r in rows]
    m["mailStatus"] = None
    if MAIL and m["orders"]:
        notification = c.execute("SELECT status FROM notifications WHERE meal=?", (m["id"],)).fetchone()
        if notification:
            m["mailStatus"] = notification["status"]


def business_data(c, live=False):
    catalog = menu(c, True, urls=live)
    meals = [dict(x) for x in c.execute("SELECT * FROM meals ORDER BY id DESC")]
    for m in meals:
        fill_meal(c, m, live)
    if not live:
        catalog["notifications"] = [dict(row) for row in c.execute("SELECT * FROM notifications")]
    return dict(
        **catalog,
        meals=meals,
        ingredients=pantry.list_items(c, catalog["dishes"]),
        quotes=quotes.list_all(c),
    )


def limit_export(request: Request):
    limits.take(("export", request.state.ip, 3, 30), reason="导出太频繁")


@manage.get("/export", dependencies=[Depends(limit_export)])
def export():
    with db() as c:
        data = business_data(c)
    return JSONResponse(data, headers={"Content-Disposition": 'attachment; filename="menu.json"'})


@manage.get("/export.zip", dependencies=[Depends(limit_export)])
def full_export():
    return download_archive(DATA, business_data)


class PantryItem(Named):
    unit: str = Field("", max_length=10)


@manage.post("/ingredients/{ident}")
def save_ingredient(ident: int, value: PantryItem):
    with db(True) as c:
        return pantry.save(c, ident, value.name, value.unit)


@manage.delete("/ingredients/{ident}")
def remove_ingredient(ident: int):
    with db(True) as c:
        pantry.remove(c, ident)
    return {"ok": True}


class QuoteBody(Model):
    text: str = Field(min_length=1, max_length=120)
    active: bool = True


@manage.post("/quotes/{ident}")
def save_quote(ident: int, value: QuoteBody):
    with db(True) as c:
        return quotes.save(c, ident, value.text, value.active)


@manage.delete("/quotes/{ident}")
def remove_quote(ident: int):
    with db(True) as c:
        quotes.remove(c, ident)
    return {"ok": True}


@manage.post("/categories/{ident}")
def save_category(ident: int, value: Named):
    with db(True) as c:
        check(
            not c.execute(
                "SELECT 1 FROM categories WHERE name=? AND id!=?", (value.name, ident)
            ).fetchone(),
            "分类已存在",
        )
        if ident:
            by_id(c, "categories", ident)
            c.execute("UPDATE categories SET name=? WHERE id=?", (value.name, ident))
        else:
            c.execute("INSERT INTO categories(name) VALUES (?)", (value.name,))
    return {"ok": True}


@manage.delete("/categories/{ident}")
def delete_category(ident: int):
    with db(True) as c:
        check(
            all(
                json.loads(r[0])["category"] != ident for r in c.execute("SELECT data FROM dishes")
            ),
            "该分类中还有菜品，请先调整分类",
        )
        c.execute("DELETE FROM categories WHERE id=?", (ident,))
    return {"ok": True}


@manage.post("/dishes/{ident}")
def save_dish(ident: int, value: Dish):
    if value.image:
        storage.path(value.image)
    check(len({x.name for x in value.options}) == len(value.options), "选项名不能重复")
    for opt in value.options:
        check(
            opt.kind == "text"
            or (
                opt.values
                and all(0 < len(x) <= 32 for x in opt.values)
                and len(set(opt.values)) == len(opt.values)
            ),
            "选项内容不能为空或重复",
        )
    with db(True) as c:
        by_id(c, "categories", value.category)
        for item in value.ingredients:
            item.id, item.name = pantry.resolve(c, item.model_dump())
        pairs = {(i.id, i.unit.lower()) for i in value.ingredients}
        check(len(pairs) == len(value.ingredients), "同一食材和单位请合并用量")
        if ident:
            by_id(c, "dishes", ident)
            c.execute("UPDATE dishes SET data=? WHERE id=?", (value.model_dump_json(), ident))
        else:
            c.execute("INSERT INTO dishes(data) VALUES (?)", (value.model_dump_json(),))
    return {"ok": True}


class Availability(Model):
    active: bool


@manage.post("/availability/{ident}")
def set_availability(ident: int, value: Availability):
    with db(True) as c:
        dish = json.loads(by_id(c, "dishes", ident)["data"])
        dish["active"] = value.active
        c.execute("UPDATE dishes SET data=? WHERE id=?", (json.dumps(dish), ident))
    return {"ok": True}


@manage.delete("/dishes/{ident}")
def delete_dish(ident: int):
    with db(True) as c:
        c.execute("DELETE FROM dishes WHERE id=?", (ident,))
    return {"ok": True}


@manage.post("/meals/{ident}")
def save_meal(ident: int, value: Meal, request: Request):
    if value.starts:
        try:
            lifecycle.reservation(value.starts)
        except (ValueError, OverflowError, OSError):
            raise HTTPException(400, "请填写有效的就餐时间")
    with db(True) as c:
        if ident:
            previous = lifecycle.effective(by_id(c, "meals", ident))
            reopening = value.opened and not previous["opened"]
            starts = value.starts
            if reopening and starts and lifecycle.reservation(starts) <= lifecycle.now():
                starts = ""
            if reopening or (previous["starts"] and not starts and value.opened):
                lifecycle.touch(c, ident)
            c.execute(
                "UPDATE meals SET title=?,starts=?,guests=?,opened=? WHERE id=?",
                (value.title, starts, value.guests, value.opened, ident),
            )
            kind = "updated" if value.opened == previous["opened"] else (
                "reopened" if value.opened else "closed")
            tables.change(c, request, ident, kind)
        else:
            limits.take(("admin-open", request.state.ip, 10, 60), reason="开桌太频繁")
            ident = lifecycle.create(c, secrets.token_urlsafe(24), value.title, value.starts,
                                     value.guests, value.opened, "chef")
    return dict(id=ident)


@manage.delete("/meals/{ident}")
def delete_meal(ident: int, revision: int, request: Request):
    with db(True) as c:
        by_id(c, "meals", ident)
        check(revision == tables.state(c, ident)[0], "点单有变，请刷新后再删除", 409)
        lifecycle.remove(c, ident)
        request.state.changed_room = ident
    return {"ok": True}


class Preparation(Model):
    servings: int = Field(gt=0, le=99, strict=True)
    answers: dict[str, list[str]] = Field(default_factory=dict, max_length=10)
    note: str = Field("", max_length=300)


class Serving(Preparation):
    id: int
    variants: list[Preparation] = Field(default_factory=list, max_length=99)

    def validate_recipe(self):
        if self.variants:
            check(len(self.variants) >= 2 and not self.answers and not self.note,
                  "拆分后请分别填写每种做法")
            check(sum(v.servings for v in self.variants) == self.servings,
                  "各做法的份数之和应等于总份数")
        for part in self.variants or [self]:
            check(
                all(0 < len(k) <= 20 and len(v) <= 20 and all(len(s) <= 120 for s in v)
                    for k, v in part.answers.items()),
                "菜品选项过长，请精简后再保存",
            )


def requested_dishes(c, ident):
    return {item["id"]: item for r in c.execute(
        "SELECT items FROM orders WHERE meal=? ORDER BY id", (ident,)
    ) for item in json.loads(r["items"])}


class MenuEdit(Model):
    mode: Literal["auto", "skip", "set"]
    serving: Optional[Serving] = None


@manage.post("/menu/{ident}/{dish_id}")
def adjust_menu(ident: int, dish_id: int, revision: int, edit: MenuEdit, request: Request):
    with db(True) as c:
        meal = by_id(c, "meals", ident)
        check(tables.state(c, ident)[0] == revision, "本桌有更新，请刷新后再调整", 409)
        plan = {item["id"]: item for item in json.loads(meal["plan"] or "[]")}
        excluded = set(json.loads(meal["excluded"]))
        excluded.discard(dish_id)
        if edit.mode == "set":
            part = edit.serving
            check(part and part.id == dish_id, "请选择正确的菜品")
            part.validate_recipe()
            dish = plan.get(dish_id)
            if not dish:
                row = c.execute("SELECT data FROM dishes WHERE id=?", (dish_id,)).fetchone()
                dish = json.loads(row["data"]) if row else requested_dishes(c, ident).get(dish_id)
            check(dish, "找不到菜品，请刷新")
            plan[dish_id] = dict(part.model_dump(exclude={"answers", "note"} if part.variants
                                                 else {"variants"}),
                                 name=dish["name"], ingredients=dish["ingredients"],
                                 requested=dish.get("requested", False) or dish_id in requested_dishes(c, ident))
        else:
            plan.pop(dish_id, None)
            if edit.mode == "skip" and dish_id in requested_dishes(c, ident):
                excluded.add(dish_id)
        c.execute("UPDATE meals SET plan=?,excluded=? WHERE id=?",
                  (json.dumps(list(plan.values())) if plan else None, json.dumps(sorted(excluded)), ident))
        tables.change(c, request, ident, "updated")
    return {"ok": True}


class Purchase(Model):
    name: str = Field(min_length=1, max_length=32)
    unit: str = Field(max_length=10)
    amount: Optional[float] = Field(None, gt=0)
    done: bool
    # 0 means not bought, null means bought with an unspecified amount.
    expected: Optional[float] = Field(ge=0)


@manage.post("/purchases/{ident}")
def purchase(ident: int, item: Purchase):
    # The browser sends the quantity actually bought. A changing menu must
    # never redirect a click to another ingredient or inflate the purchase.
    with db(True) as c:
        rows = json.loads(by_id(c, "meals", ident)["shopping"])
        keep = []
        bought = 0
        for row in rows:
            if (row["name"], row["unit"], row["amount"] is None) == (
                    item.name, item.unit, item.amount is None):
                bought = row.get("bought", row["amount"] if row["done"] else 0)
            else:
                keep.append(row)
        check(item.expected == bought, "该食材的已购数量有变，请核对后再操作", 409)
        if item.done:
            keep.append(item.model_dump(exclude={"expected"}))
        c.execute("UPDATE meals SET shopping=? WHERE id=?", (json.dumps(keep), ident))
    return {"ok": True}


@manage.post("/plan/{ident}")
def confirm(ident: int, plan: list[Serving], request: Request,
            latest_order: Optional[int] = None, revision: Optional[int] = None):
    check(0 < len(plan) <= 100 and len({p.id for p in plan}) == len(plan), "请先选择菜品")
    with db(True) as c:
        m = by_id(c, "meals", ident)
        if revision is not None or c.execute(
                "SELECT 1 FROM participants WHERE meal=? LIMIT 1", (ident,)).fetchone():
            check(revision == tables.state(c, ident)[0], "点单有变，请刷新核对口味和忌口后再确认", 409)
        elif latest_order is not None:
            latest = c.execute("SELECT COALESCE(MAX(id),0) FROM orders WHERE meal=?", (ident,)).fetchone()[0]
            check(latest == latest_order, "刚有新点单，请返回刷新记录，核对口味后再确认", 409)
        available = requested_dishes(c, ident)
        excluded = sorted(available.keys() - {p.id for p in plan})
        for row in c.execute("SELECT * FROM dishes"):
            available[row["id"]] = json.loads(row["data"])
        for saved in json.loads(m["plan"] or "[]"):
            available[saved["id"]] = saved
        final, totals = [], defaultdict(Decimal)
        for p in plan:
            check(p.id in available, "菜品不存在，请刷新")
            p.validate_recipe()
            dish = available[p.id]
            final.append(
                dict(**p.model_dump(exclude={"answers", "note"} if p.variants else {"variants"}),
                     name=dish["name"], ingredients=dish["ingredients"])
            )
            for item in dish["ingredients"]:
                amount, unit = item["amount"], item["unit"]
                if amount is not None and unit in ("千克", "kg", "公斤", "升", "L"):
                    amount = Decimal(str(amount)) * 1000
                    unit = "毫升" if unit in ("升", "L") else "克"
                unit = {"g": "克", "ml": "毫升"}.get(unit, unit)
                totals[(item["name"], unit, amount is None)] += (
                    Decimal(str(amount or 0)) * p.servings
                )
        previous = {
            (row["name"], row["unit"], row["amount"] is None): row
            for row in json.loads(m["shopping"])
        }
        shopping = []
        for key, total in totals.items():
            name, unit, unspecified = key
            amount = None if unspecified else float(total)
            old = previous.get(key, {})
            row = dict(name=name, unit=unit, amount=amount, done=False)
            if unspecified:
                row["done"] = old.get("done", False)
            else:
                # Retain partial purchases across repeated revisions, in canonical units.
                # A smaller plan can be fully covered with some stock left over.
                bought = old.get("bought", old["amount"] if old.get("done") else 0)
                if bought:
                    row["bought"] = bought
                    row["done"] = bought >= amount
            shopping.append(row)
        c.execute(
            "UPDATE meals SET opened=0,plan=?,shopping=?,excluded=? WHERE id=?",
            (json.dumps(final), json.dumps(shopping), json.dumps(excluded), ident),
        )
        tables.change(c, request, ident, "closed")
    return dict(shopping=shopping)


@manage.post("/shopping/{ident}/{index}")
def toggle(ident: int, index: int):
    with db(True) as c:
        items = json.loads(by_id(c, "meals", ident)["shopping"])
        check(0 <= index < len(items), "采购项不存在")
        row = items[index]
        row["done"] = not row["done"]
        row.pop("bought", None)
        c.execute("UPDATE meals SET shopping=? WHERE id=?", (json.dumps(items), ident))
    return {"ok": True}


@manage.post("/ticket")
def sign(request: Request):
    limits.take(("upload-ticket", request.state.ip, 30, 60))
    return storage.ticket()


@manage.post("/images/{name}")
async def upload(name: str, request: Request):
    from starlette.concurrency import run_in_threadpool

    limits.take(("upload", request.state.ip, 30, 60))
    return await run_in_threadpool(storage.finish, name, DATA / "pictures", await request.body())


app.include_router(manage)
app.mount("/pictures", StaticFiles(directory=DATA / "pictures", check_dir=False))
if (ROOT / "dist").is_dir():
    app.mount("/assets", StaticFiles(directory=ROOT / "dist/assets"))


@app.get("/favicon.ico")
def favicon():
    return FileResponse(ROOT / "src/favicon.ico", media_type="image/x-icon",
                        headers={"Cache-Control": "public, max-age=86400"})


@app.get("/")
@app.get("/admin")
@app.get("/i/{invite}")
def page(request: Request):
    # Enable only for a release whose complete CDN build was verified before activation.
    entry = ROOT / "dist/index.html"
    if (request.url.path != "/admin" and not DEMO and
            (ROOT / ".cdn-ready").is_file() and CDN_SWITCH.is_file()
            and (ROOT / "dist-cdn/index.html").is_file()):
        entry = ROOT / "dist-cdn/index.html"
    headers = {"Cache-Control": "no-store"}
    if request.url.path == "/admin":
        return FileResponse(entry, headers=headers)

    html = entry.read_text(encoding="utf-8")
    try:
        data = browse(request.path_params.get("invite", ""), request)
        html = guest_payload.embed(html, data)
    except RateLimited:
        raise
    except (HTTPException, sqlite3.Error, ValueError):
        # Let the usual API path handle expired invitations or transient failures.
        pass
    response = Response(html, media_type="text/html", headers=headers)
    record_visit(request)
    return response


@app.post("/api/visit")
def visit(request: Request):
    response = Response(status_code=204)
    if os.getenv("MENU_PUBLIC_SNAPSHOT") == "1":
        record_visit(request)
    return response


def record_visit(request: Request):
    try:
        visitor = request.state.visitor
        limits.take(("visit", visitor, 1, 5), ("visit-ip", request.state.ip, 150, 60))
        request.app.state.ops.visit(visitor)
    except (RateLimited, sqlite3.Error):
        pass  # Counters should not prevent guests opening the menu.
