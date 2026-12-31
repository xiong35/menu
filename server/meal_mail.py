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
            schedule(c, row["meal"], True)


def orders(c, meal):
    return c.execute("""SELECT id,name,note,items FROM orders
        WHERE meal=? AND items!='[]' ORDER BY id""", (meal,)).fetchall()


def fingerprint(rows):
    # Ignore readiness, nicknames, dish ordering and kitchen-only recipe changes.
    content = []
    for row in rows:
        dishes = sorted((i["id"], i["name"], i["choices"]) for i in json.loads(row["items"]))
        content.append((row["id"], row["note"], dishes))
    return hashlib.sha256(json.dumps(content, ensure_ascii=False).encode()).hexdigest()


def joined(c, meal):
    # A new seat can invalidate an imminent all-ready send, but cannot start a new one.
    c.execute("""UPDATE notifications SET all_ready=0,due=?
        WHERE meal=? AND status='queued' AND all_ready=1""", (time() + IDLE_SECONDS, meal))


def schedule(c, meal, enabled):
    rows = orders(c, meal)
    if not rows:
        # Cancel unsent changes without forgetting the last delivered menu.
        c.execute("DELETE FROM notifications WHERE meal=? AND sent IS NULL", (meal,))
        c.execute("UPDATE notifications SET status='sent',fingerprint=sent WHERE meal=?", (meal,))
        return
    ready = not c.execute("SELECT 1 FROM participants WHERE meal=? AND ready=0 LIMIT 1",
                          (meal,)).fetchone()
    key = fingerprint(rows)
    old = c.execute("SELECT * FROM notifications WHERE meal=?", (meal,)).fetchone()
    if old and old["fingerprint"] == key:
        # A retry, rename or repeat click must not postpone the deadline or reset backoff.
        if old["status"] == "queued":
            if old["all_ready"] != ready:
                due = time() if ready else time() + IDLE_SECONDS
                c.execute("UPDATE notifications SET all_ready=?,due=? WHERE meal=?", (ready, due, meal))
            return
        if not (old["status"] == "off" and enabled and ready and not old["all_ready"]):
            return
    due = time() + (0 if ready else IDLE_SECONDS)
    status = "queued" if enabled else "off"
    if old and old["sent"] == key:
        status = "sent"
    c.execute("""INSERT INTO notifications(meal,status,due,fingerprint,all_ready) VALUES(?,?,?,?,?)
        ON CONFLICT(meal) DO UPDATE SET status=excluded.status,due=excluded.due,
            fingerprint=excluded.fingerprint,all_ready=excluded.all_ready,attempts=0""",
        (meal, status, due, key, ready))


def pending(c):
    job = c.execute("""SELECT n.*,m.title,m.starts FROM notifications n JOIN meals m ON m.id=n.meal
        WHERE n.status='queued' AND n.due<=? ORDER BY n.due LIMIT 1""", (time(),)).fetchone()
    if job:
        return dict(job, orders=orders(c, job["meal"]))


def complete(c, job, success):
    # SMTP runs outside the transaction. A concurrent edit must retain its own deadline.
    if success:
        c.execute("""UPDATE notifications SET sent=?,
            status=CASE WHEN fingerprint=? THEN 'sent' ELSE 'queued' END
            WHERE meal=? AND EXISTS (SELECT 1 FROM orders o WHERE o.meal=notifications.meal AND o.items!='[]')""", (job["fingerprint"], job["fingerprint"], job["meal"]))
    else:
        status = "failed" if job["attempts"] >= 4 else "queued"
        c.execute("""UPDATE notifications SET status=?,attempts=attempts+1,due=?
            WHERE meal=? AND fingerprint=? AND due=? AND status='queued'""",
            (status, time() + 30 * 3 ** job["attempts"], job["meal"], job["fingerprint"], job["due"]))


def summary(job, origin):
    dishes = {}
    notes = []
    for order in job["orders"]:
        name = order["name"] or "匿名客人"
        for item in json.loads(order["items"]):
            _, diners = dishes.setdefault(item["id"], (item["name"], []))
            choices = "；".join(item["choices"])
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
