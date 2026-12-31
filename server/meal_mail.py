"""One persistent chef notification per table, handled by the single mail worker."""
import hashlib
import json
from time import time

IDLE_SECONDS = 15 * 60


def migrate(c):
    legacy = any(r["name"] == "order_id" for r in c.execute("PRAGMA table_info(notifications)"))
    if legacy:
        c.execute("ALTER TABLE notifications RENAME TO order_notifications")
    c.execute("""CREATE TABLE IF NOT EXISTS notifications(
        meal INTEGER PRIMARY KEY, status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
        due REAL NOT NULL, fingerprint TEXT NOT NULL, sent TEXT, all_ready INTEGER NOT NULL)""")
    c.execute("CREATE INDEX IF NOT EXISTS mail_due ON notifications(status,due)")
    if legacy:
        # Keep the old log for reference. Only actually pending jobs should survive the upgrade.
        for row in c.execute("""SELECT DISTINCT o.meal FROM order_notifications n
                JOIN orders o ON o.id=n.order_id WHERE n.status='queued'"""):
            schedule(c, row["meal"], True, has_items=False)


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


def fingerprint(rows):
    # Ignore readiness, nicknames, dish ordering and kitchen-only recipe changes.
    content = [(r["id"], r["note"], sorted(r["items"])) for r in rows]
    return hashlib.sha256(json.dumps(content, ensure_ascii=False).encode()).hexdigest()


def joined(c, meal):
    # A new seat can invalidate an imminent all-ready send, but cannot start a new one.
    c.execute("""UPDATE notifications SET all_ready=0,due=?
        WHERE meal=? AND status='queued' AND all_ready=1""", (time() + IDLE_SECONDS, meal))


def cancel(c, meal):
    # Cancel unsent changes without forgetting the last delivered menu.
    c.execute("DELETE FROM notifications WHERE meal=? AND sent IS NULL", (meal,))
    c.execute("UPDATE notifications SET status='sent',fingerprint=sent WHERE meal=?", (meal,))


def schedule(c, meal, enabled, *, changed=True, has_items=True):
    if not enabled:
        return
    if not has_items and not c.execute(
        "SELECT 1 FROM orders WHERE meal=? AND items!='[]' LIMIT 1", (meal,)
    ).fetchone():
        cancel(c, meal)
        return

    ready = not c.execute("SELECT 1 FROM participants WHERE meal=? AND ready=0 LIMIT 1",
                          (meal,)).fetchone()
    due = time() + (0 if ready else IDLE_SECONDS)
    if not changed:
        # A readiness toggle can expedite or defer a pending job, not reset its retries.
        updated = c.execute("""UPDATE notifications SET all_ready=?, due=?
            WHERE meal=? AND status='queued' AND all_ready!=?""", (ready, due, meal, ready))
        if updated.rowcount or not ready:
            return
        # A draft may predate SMTP configuration. Only its first confirmation starts a job.
        if c.execute("SELECT 1 FROM notifications WHERE meal=? AND status!='off'", (meal,)).fetchone():
            return

    # An empty fingerprint marks a snapshot that has not yet been evaluated by the worker.
    c.execute("""INSERT INTO notifications(meal,status,due,fingerprint,all_ready) VALUES(?,'queued',?,'',?)
        ON CONFLICT(meal) DO UPDATE SET status='queued',due=excluded.due,
            fingerprint='',all_ready=excluded.all_ready,attempts=0""", (meal, due, ready))


def pending(c):
    job = c.execute("""SELECT n.*,m.title,m.starts,t.revision FROM notifications n
        JOIN meals m ON m.id=n.meal LEFT JOIN table_state t ON t.meal=n.meal
        WHERE n.status='queued' AND n.due<=? ORDER BY n.due LIMIT 1""", (time(),)).fetchone()
    if job:
        rows = c.execute("""SELECT id,name,note,items FROM orders
            WHERE meal=? AND items!='[]' ORDER BY id""", (job["meal"],)).fetchall()
        return dict(job, orders=rows)


def prepare(job):
    # Run after releasing the read transaction. Decode once for both deduplication and the email.
    for index, row in enumerate(job["orders"]):
        items = [(i["id"], i["name"], i["choices"]) for i in json.loads(row["items"])]
        job["orders"][index] = dict(row, items=items)
    job["fingerprint"] = fingerprint(job["orders"])
    return job["fingerprint"] != job["sent"]


def complete(c, job, success):
    # SMTP runs outside the transaction. Even jobs with the same deadline can be different.
    key, meal = job["fingerprint"], job["meal"]
    state = c.execute("SELECT revision FROM table_state WHERE meal=?", (meal,)).fetchone()
    if (state[0] if state else None) != job["revision"]:
        if success and job["orders"]:
            # Remember what was delivered, leaving the newer job's deadline and status intact.
            c.execute("UPDATE notifications SET sent=? WHERE meal=?", (key, meal))
        return
    if not job["orders"]:
        cancel(c, meal)
    elif success:
        c.execute("UPDATE notifications SET sent=?,fingerprint=?,status='sent' WHERE meal=?",
                  (key, key, meal))
    else:
        status = "failed" if job["attempts"] >= 4 else "queued"
        c.execute("""UPDATE notifications SET status=?,attempts=attempts+1,due=?,fingerprint=?
            WHERE meal=?""", (status, time() + 30 * 3 ** job["attempts"], key, meal))


def summary(job, origin):
    dishes = {}
    notes = []
    for order in job["orders"]:
        name = order["name"] or "匿名客人"
        for dish_id, dish_name, answers in order["items"]:
            _, diners = dishes.setdefault(dish_id, (dish_name, []))
            choices = "；".join(answers)
            diners.append(f"{name}（{choices}）" if choices else name)
        if order["note"]:
            notes.append(f"{name}：{order['note']}")
    reason = "大家都点好了" if job["all_ready"] else f"{IDLE_SECONDS // 60} 分钟没有更新，部分客人还没点好"
    lines = [job["title"], job["starts"].replace("T", " ") or "用餐时间待定", reason,
             f"{len(job['orders'])} 人选菜，共 {len(dishes)} 道菜", ""]
    for dish, diners in sorted(dishes.values(), key=lambda d: -len(d[1])):
        lines.extend([f"{dish} · {len(diners)} 人想吃", "、".join(diners), ""])
    if notes:
        lines.extend(["客人留言", *notes, ""])
    if origin:
        lines.append(f"查看厨房最新点单  {origin}/admin")
    return "\n".join(lines)
