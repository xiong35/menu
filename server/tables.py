"""Small, public table snapshots and per-browser private selections."""
import asyncio
import json
import secrets
from collections import defaultdict, deque

from fastapi import HTTPException
from fastapi.responses import StreamingResponse
from starlette.concurrency import run_in_threadpool

from . import lifecycle
from .paths import ROOT
from .rate_limits import RateLimited

MAX_GUESTS = 30
PRESENCE_SECONDS = 10 * 60
PREFIX_FILE = ROOT / "src" / "alias-prefixes.json"


def migrate(c):
    c.execute("""CREATE TABLE IF NOT EXISTS participants(
        id INTEGER PRIMARY KEY, meal INTEGER NOT NULL, editor TEXT NOT NULL,
        alias TEXT NOT NULL, order_id INTEGER UNIQUE, version INTEGER NOT NULL DEFAULT 0,
        ready INTEGER NOT NULL DEFAULT 0, mutation TEXT,
        UNIQUE(meal,editor))""")
    c.execute("""CREATE TABLE IF NOT EXISTS table_state(
        meal INTEGER PRIMARY KEY, revision INTEGER NOT NULL, activity TEXT NOT NULL)""")
    c.execute("CREATE INDEX IF NOT EXISTS orders_by_meal ON orders(meal,id)")


def record_change(c, meal, kind, **details):
    # The transaction that changes the order also advances the kitchen's review version.
    c.execute("""INSERT INTO table_state VALUES(?,1,?)
        ON CONFLICT(meal) DO UPDATE SET revision=revision+1,activity=excluded.activity""",
        (meal, json.dumps(dict(kind=kind, **details))))


def change(c, request, meal, kind, **details):
    record_change(c, meal, kind, **details)
    request.state.changed_room = meal


def state(c, meal):
    row = c.execute("SELECT * FROM table_state WHERE meal=?", (meal,)).fetchone()
    return (row["revision"], json.loads(row["activity"])) if row else (0, None)


def cutoff():
    return lifecycle.now() - PRESENCE_SECONDS


def present(c, meal):
    return [dict(row) for row in c.execute(
        """SELECT id,alias,ready,order_id FROM participants
           WHERE meal=? AND last_seen>? ORDER BY id""", (meal, cutoff()))]


def touch(c, request, member):
    """Presence must never invalidate an order or a chef's review."""
    now = lifecycle.now()
    returning = member["last_seen"] <= now - PRESENCE_SECONDS
    if returning:
        require_seat(c, member["meal"], member["id"])
        request.state.changed_room = member["meal"]
    c.execute("UPDATE participants SET last_seen=? WHERE id=?", (now, member["id"]))
    return returning


def summary(c, m):
    revision, activity = state(c, m["id"])
    counts = {}
    total = legacy = 0
    # Legacy orders have a name but no participant row.
    for row in c.execute("""SELECT o.items, coalesce(p.alias,o.name) AS alias, p.id AS person FROM orders o
            LEFT JOIN participants p ON p.order_id=o.id WHERE o.meal=? ORDER BY o.id""", (m["id"],)):
        items = json.loads(row["items"])
        if not items:
            continue
        total += 1
        legacy += row["person"] is None
        for item in items:
            count = counts.setdefault(item["id"], dict(id=item["id"], name=item["name"], count=0, aliases=[]))
            count["count"] += 1
            count["aliases"].append(row["alias"] or "匿名客人")
    people = present(c, m["id"])
    return dict(revision=revision, activity=activity, total=total, participants=legacy+len(people),
                activeIds=[p["id"] for p in people], ready=legacy+sum(p["ready"] for p in people),
                counts=sorted(counts.values(), key=lambda d: -d["count"]),
                meal=dict(title=m["title"], starts=m["starts"], guests=m["guests"],
                          opened=bool(m["opened"]), expiresAt=m["expiresAt"]))


def selection_changed(old, items, previous, note):
    """Compare only the editing guest's already decoded choices, ignoring order and nickname."""
    if len(old) != len(items):
        return True
    if not items:
        return False
    if not previous or previous["note"] != note:
        return True
    for item in items:
        before = old.get(item["id"])
        if not before or before["name"] != item["name"] or before["choices"] != item["choices"]:
            return True
    return False


def editor_row(c, meal, key):
    return c.execute("SELECT * FROM participants WHERE meal=? AND editor=?", (meal, key)).fetchone()


def require_seat(c, meal, returning_id=0):
    # Keep a seat for a saved order, but release empty seats after inactivity.
    seats = c.execute("""SELECT
        (SELECT count(*) FROM participants p LEFT JOIN orders o ON o.id=p.order_id
            WHERE p.meal=? AND p.id!=? AND (p.last_seen>? OR o.items!='[]' OR o.note!='')) +
        (SELECT count(*) FROM orders o WHERE meal=? AND NOT EXISTS
            (SELECT 1 FROM participants p WHERE p.order_id=o.id))""",
        (meal, returning_id, cutoff(), meal)).fetchone()[0]
    if seats >= MAX_GUESTS:
        raise HTTPException(409, f"这桌已满 {MAX_GUESTS} 人，请另开一桌")


def join(c, meal, key, alias, order_id=None, ready=False):
    if not alias:
        names = {item["name"] for row in c.execute("SELECT data FROM dishes")
                 if (dish := json.loads(row[0]))["active"]
                 for item in dish["ingredients"] if 0 < len(item["name"]) < 24}
        ingredient = secrets.choice(sorted(names)) if names else "小葱"
        prefixes = json.loads(PREFIX_FILE.read_text(encoding="utf-8"))
        alias = secrets.choice([p for p in prefixes if len(p + ingredient) <= 24]) + ingredient
    used = {p[0] for p in c.execute("SELECT alias FROM participants WHERE meal=?", (meal,))}
    name = alias
    suffix = 1
    while name in used:
        suffix += 1
        name = alias[:24-len(str(suffix))] + str(suffix)
    c.execute("INSERT INTO participants(meal,editor,alias,order_id,ready,ever_ready,last_seen) VALUES(?,?,?,?,?,?,?)",
              (meal, key, name, order_id, ready, ready, lifecycle.now()))
    return editor_row(c, meal, key)


def private(c, member):
    order = c.execute("SELECT items,note FROM orders WHERE id=?", (member["order_id"],)).fetchone()
    items = []
    if order:
        for item in json.loads(order["items"]):
            answers = {opt["name"]: opt["values"] for opt in item.get("selections", [])}
            items.append(dict(id=item["id"], answers=answers))
    return dict(id=member["id"], mutation=member["mutation"], order=member["order_id"], version=member["version"],
                alias=member["alias"], ready=bool(member["ready"]), items=items,
                note=order["note"] if order else "")


class TableStream(StreamingResponse):
    """Count the full ASGI response, including errors before the first frame."""

    def __init__(self, stream, streams, ip):
        super().__init__(stream, media_type="text/event-stream",
                         headers={"X-Accel-Buffering": "no", "Cache-Control": "no-store"})
        self.streams = streams
        self.ip = ip

    async def __call__(self, scope, receive, send):
        streams, ip = self.streams, self.ip
        count = streams.connections.get(ip, 0)
        if count >= 80 or streams.total >= 400:
            return await RateLimited(15, "实时连接较多").response()(scope, receive, send)
        streams.connections[ip] = count + 1
        streams.total += 1
        try:
            await super().__call__(scope, receive, send)
        finally:
            streams.total -= 1
            streams.connections[ip] -= 1
            if not streams.connections[ip]:
                del streams.connections[ip]
            await self.body_iterator.aclose()


class Streams:
    """One ASGI worker. Wake listeners after commit, never hold a DB connection while waiting."""

    def __init__(self):
        self.listeners = defaultdict(dict)
        self.connections = {}
        self.total = 0

    def wake(self, room):
        for event in self.listeners.get(room, ()):
            event.set()

    def stomp(self, room, actor, alias):
        # Live only. No replay, order mutation or kitchen revision change.
        data = json.dumps(dict(actor=actor, alias=alias), ensure_ascii=False)
        for event, notices in self.listeners.get(room, {}).items():
            notices.append(f"event: roach\ndata: {data}\n\n")
            event.set()

    def response(self, request, room, read):
        ip = request.client.host if request.client else ""

        async def stream():
            changed = asyncio.Event()
            notices = deque(maxlen=3)
            self.listeners[room][changed] = notices
            last = None
            try:
                while not await request.is_disconnected():
                    changed.clear()
                    if not request.app.state.ops.allowed(request.client.host if request.client else ""):
                        return
                    while notices:
                        yield notices.popleft()
                    try:
                        data = await run_in_threadpool(read)
                    except HTTPException as exc:
                        if exc.status_code != 404:
                            raise
                        yield "event: removed\ndata: {}\n\n"
                        return
                    snapshot = (data["revision"], data.get("activeIds"))
                    if snapshot != last:
                        last = snapshot
                        yield f"id: {data['revision']}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"
                    else:
                        yield ": ping\n\n"
                    try:
                        await asyncio.wait_for(changed.wait(), 15)
                    except asyncio.TimeoutError:
                        pass
            finally:
                del self.listeners[room][changed]
                if not self.listeners[room]:
                    del self.listeners[room]

        return TableStream(stream(), self, ip)
