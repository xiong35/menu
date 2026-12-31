"""Meal deadlines in UTC seconds. Reservation strings are local Beijing time."""
from datetime import datetime, timedelta, timezone
from time import time

HOUR = 3600
DAY = 24 * HOUR
BEIJING = timezone(timedelta(hours=8))


def now():
    return int(time())


def migrate(c):
    columns = {r["name"] for r in c.execute("PRAGMA table_info(meals)")}
    if "created_by" not in columns:
        c.execute("ALTER TABLE meals ADD COLUMN created_by TEXT NOT NULL DEFAULT 'legacy'")
        c.execute("ALTER TABLE meals ADD COLUMN created_at INTEGER")
        c.execute("ALTER TABLE meals ADD COLUMN last_activity_at INTEGER")
        # Unknown origin is permanent protection against automatic deletion.
        c.execute("UPDATE meals SET last_activity_at=? WHERE opened=1 AND starts=''", (now(),))
    if not any(r["name"] == "ever_ready" for r in c.execute("PRAGMA table_info(participants)")):
        c.execute("ALTER TABLE participants ADD COLUMN ever_ready INTEGER NOT NULL DEFAULT 0")
        c.execute("UPDATE participants SET ever_ready=ready")
    c.execute("CREATE INDEX IF NOT EXISTS active_meals ON meals(id) WHERE opened=1")
    # Existing SQLite tables use INTEGER PRIMARY KEY and would recycle a deleted highest id.
    # A stale kitchen tab must never be able to update another meal under the same id.
    c.execute("CREATE TABLE IF NOT EXISTS meal_sequence(singleton INTEGER PRIMARY KEY, last_id INTEGER)")
    c.execute("INSERT OR IGNORE INTO meal_sequence SELECT 1,coalesce(max(id),0) FROM meals")


def create(c, token, title, starts, guests, opened, source, ordered=False):
    # Called inside the same immediate transaction as the order.
    c.execute("UPDATE meal_sequence SET last_id=max(last_id,coalesce((SELECT max(id) FROM meals),0))+1")
    stamp = now()
    return c.execute("""INSERT INTO meals(id,token,title,starts,guests,opened,created_by,created_at,last_activity_at)
        SELECT last_id,?,?,?,?,?,?,?,? FROM meal_sequence WHERE singleton=1""",
        (token, title, starts, guests, opened, source, stamp, stamp if ordered else None)).lastrowid


def reservation(starts):
    return int(datetime.strptime(starts, "%Y-%m-%dT%H:%M").replace(tzinfo=BEIJING).timestamp())


def deadline(m):
    if m["starts"]:
        try:
            return reservation(m["starts"]) + 2 * HOUR
        except (ValueError, OverflowError, OSError):
            # Leave an unparseable historical booking for the chef to correct.
            return None
    if m["last_activity_at"] is not None:
        return m["last_activity_at"] + 3 * DAY
    if m["created_at"] is not None and m["created_by"] in ("chef", "guest"):
        return m["created_at"] + (7 * DAY if m["created_by"] == "chef" else DAY)
    return None


def effective(m, stamp=None):
    """Enforce the deadline even during the interval between two cleanup runs."""
    end = deadline(m) if m["opened"] else None
    opened = bool(m["opened"]) and (end is None or end > (now() if stamp is None else stamp))
    return dict(m, opened=opened, expiresAt=end if opened else None)


def touch(c, meal):
    c.execute("UPDATE meals SET last_activity_at=? WHERE id=?", (now(), meal))


def remove(c, meal):
    if c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='order_notifications'").fetchone():
        c.execute("DELETE FROM order_notifications WHERE order_id IN (SELECT id FROM orders WHERE meal=?)",
                  (meal,))
    for table in ("notifications", "participants", "orders", "table_state"):
        c.execute(f"DELETE FROM {table} WHERE meal=?", (meal,))
    c.execute("DELETE FROM meals WHERE id=?", (meal,))


def disposable(c, m):
    if (m["created_by"] not in ("guest", "chef") or m["starts"] or
            m["last_activity_at"] is not None):
        return False
    if c.execute("""SELECT 1 FROM meals WHERE id=? AND
                    (coalesce(plan,'')!='' OR shopping!='[]')""", (m["id"],)).fetchone():
        return False
    # Defend against missing lifecycle metadata and notes on otherwise empty orders.
    return not c.execute("""SELECT 1 FROM orders WHERE meal=? AND
        (items!='[]' OR coalesce(note,'')!='') LIMIT 1""", (m["id"],)).fetchone()
