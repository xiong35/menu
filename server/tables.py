"""Small, public table snapshots and per-browser private selections."""
import asyncio
import json
import secrets
from collections import defaultdict
from pathlib import Path
from typing import Optional

from fastapi.responses import StreamingResponse
from starlette.concurrency import run_in_threadpool

PREFIX_FILE = Path(__file__).with_name("alias-prefixes.json")


def migrate(c):
    c.execute("""CREATE TABLE IF NOT EXISTS participants(
        id INTEGER PRIMARY KEY, meal INTEGER NOT NULL, editor TEXT NOT NULL,
        alias TEXT NOT NULL, order_id INTEGER UNIQUE, version INTEGER NOT NULL DEFAULT 0,
        ready INTEGER NOT NULL DEFAULT 0, mutation TEXT,
        UNIQUE(meal,editor))""")
    c.execute("""CREATE TABLE IF NOT EXISTS table_state(
        meal INTEGER PRIMARY KEY, revision INTEGER NOT NULL, activity TEXT NOT NULL)""")
    c.execute("CREATE INDEX IF NOT EXISTS orders_by_meal ON orders(meal,id)")


def change(c, request, meal, kind, **details):
    # The transaction that changes the order also advances the kitchen's review version.
    c.execute("""INSERT INTO table_state VALUES(?,1,?)
        ON CONFLICT(meal) DO UPDATE SET revision=revision+1,activity=excluded.activity""",
        (meal, json.dumps(dict(kind=kind, **details))))
    request.state.changed_room = meal


def state(c, meal):
    row = c.execute("SELECT * FROM table_state WHERE meal=?", (meal,)).fetchone()
    return (row["revision"], json.loads(row["activity"])) if row else (0, None)


def summary(c, m):
    revision, activity = state(c, m["id"])
    counts = {}
    total = ready = 0
    # Older, immutable orders each count as one completed selection.
    for row in c.execute("""SELECT o.items, coalesce(p.ready,1) AS ready FROM orders o
            LEFT JOIN participants p ON p.order_id=o.id WHERE o.meal=?""", (m["id"],)):
        items = json.loads(row["items"])
        if not items:
            continue
        total += 1
        ready += row["ready"]
        for item in items:
            count = counts.setdefault(item["id"], dict(id=item["id"], name=item["name"], count=0))
            count["count"] += 1
    waiting = c.execute("""SELECT count(*) FROM participants p LEFT JOIN orders o ON p.order_id=o.id
        WHERE p.meal=? AND (o.id IS NULL OR o.items='[]')""", (m["id"],)).fetchone()[0]
    return dict(revision=revision, activity=activity, total=total, participants=total+waiting,
                ready=ready, counts=sorted(counts.values(), key=lambda d: -d["count"]),
                meal=dict(title=m["title"], starts=m["starts"], guests=m["guests"],
                          opened=bool(m["opened"])))


def editor_row(c, meal, key):
    return c.execute("SELECT * FROM participants WHERE meal=? AND editor=?", (meal, key)).fetchone()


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
    c.execute("INSERT INTO participants(meal,editor,alias,order_id,ready) VALUES(?,?,?,?,?)",
              (meal, key, name, order_id, ready))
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


class Streams:
    """One ASGI worker. Wake listeners after commit, never hold a DB connection while waiting."""

    def __init__(self):
        self.listeners = defaultdict(set)

    def wake(self, room):
        for event in self.listeners.get(room, ()):
            event.set()

    def response(self, request, room, read):
        async def stream():
            changed = asyncio.Event()
            self.listeners[room].add(changed)
            last: Optional[int] = None
            try:
                while not await request.is_disconnected():
                    changed.clear()
                    if not request.app.state.ops.allowed(request.client.host if request.client else ""):
                        return
                    data = await run_in_threadpool(read)
                    if data["revision"] != last:
                        last = data["revision"]
                        yield f"id: {last}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"
                    else:
                        yield ": ping\n\n"
                    try:
                        await asyncio.wait_for(changed.wait(), 15)
                    except asyncio.TimeoutError:
                        pass
            finally:
                self.listeners[room].discard(changed)
                if not self.listeners[room]:
                    del self.listeners[room]

        return StreamingResponse(stream(), media_type="text/event-stream",
                                 headers={"X-Accel-Buffering": "no", "Cache-Control": "no-store"})
