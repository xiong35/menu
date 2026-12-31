import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from server import lifecycle, main, storage
from server.lifecycle import DAY, HOUR


class LifecycleTests(unittest.TestCase):
    def setUp(self):
        main.limits.clear()
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        for item in (patch.object(main, "DATA", Path(tmp.name)), patch.object(main, "DEMO", True),
                     patch.object(main, "MAIL", False), patch.object(storage, "client", None)):
            item.start()
            self.addCleanup(item.stop)
        clock = patch.object(lifecycle, "now", return_value=lifecycle.reservation("2026-01-01T12:00"))
        self.now = clock.start()
        self.addCleanup(clock.stop)
        self.client = TestClient(main.app, headers={"origin": "http://testserver", "x-menu": "1"})
        self.client.__enter__()
        self.addCleanup(self.client.__exit__, None, None, None)
        self.client.post("/api/login", json={"password": ""}).raise_for_status()

    def post(self, path, **data):
        r = self.client.post("/api/" + path, json=data)
        r.raise_for_status()
        return r.json()

    def guest(self, items=None, key="a"):
        result = self.post("tables", editor=key*64, proof=key*64, items=items or [], name="小熊")
        return "tables/" + result["token"]

    def meal(self, ident):
        r = self.client.get(f"/api/admin/meals/{ident}")
        r.raise_for_status()
        return r.json()

    def edit(self, path, version, items, ready=False, **extra):
        return self.post(path + "/selection", editor="a"*64, alias="小熊", version=version,
                         mutation=f"{version:064x}", items=items, ready=ready, **extra)

    def test_guest_empty_join_does_not_extend_and_deleted_id_is_not_reused(self):
        path = self.guest()
        self.now.return_value += DAY - 1
        self.post(path + "/join", editor="b"*64)
        self.assertNotIn(2, main.cleanup_meals())
        self.now.return_value += 1
        self.assertFalse(self.meal(2)["opened"])
        self.assertEqual(self.client.post("/api/" + path + "/join", json={"editor": "c"*64}).status_code, 409)
        self.assertIn(2, main.cleanup_meals())
        self.assertEqual(self.client.get("/api/" + path).status_code, 404)
        with main.db() as c:
            for table in ("participants", "table_state", "orders", "notifications"):
                self.assertFalse(c.execute(f"SELECT 1 FROM {table} WHERE meal=2").fetchone())
        self.assertGreater(self.post("admin/meals/0", title="新桌")["id"], 2)

    def test_chef_empty_one_week_and_reservations_take_priority(self):
        empty = self.post("admin/meals/0", title="空桌")["id"]
        booked = self.post("admin/meals/0", title="预约", starts="2026-01-15T12:00")["id"]
        self.now.return_value += 7*DAY - 1
        self.assertNotIn(empty, main.cleanup_meals())
        self.now.return_value += 1
        self.assertIn(empty, main.cleanup_meals())
        self.assertTrue(self.meal(booked)["opened"])
        self.now.return_value += 7*DAY + 2*HOUR - 1
        self.assertTrue(self.meal(booked)["opened"])
        self.now.return_value += 1
        self.assertFalse(self.meal(booked)["opened"])
        main.cleanup_meals()
        m = self.meal(booked)
        self.post(f"admin/meals/{booked}", **dict(m, opened=True))
        fresh = self.meal(booked)
        self.assertEqual(fresh["starts"], "")
        self.assertEqual(fresh["expiresAt"], self.now.return_value + 3*DAY)
        self.now.return_value += 3*DAY
        main.cleanup_meals()
        self.assertFalse(self.meal(booked)["opened"])

    @patch.object(main.limits, "clock", return_value=100)
    def test_only_meaningful_activity_extends_and_clearing_does_not_delete(self, clock):
        path = self.guest([{"id": 1}])
        self.now.return_value += HOUR
        self.edit(path, 0, [{"id": 1}], True)
        first = self.now.return_value
        self.now.return_value += HOUR
        self.edit(path, 1, [{"id": 1}])
        clock.return_value += 5
        self.edit(path, 2, [{"id": 1}], True)
        self.post(path + "/selection", editor="a"*64, alias="新昵称", version=3,
                  mutation="b"*64, items=[{"id": 1}], ready=False)
        self.assertEqual(self.meal(2)["last_activity_at"], first)
        self.edit(path, 4, [{"id": 1}], note="少油")
        self.assertEqual(self.meal(2)["last_activity_at"], self.now.return_value)
        self.now.return_value += HOUR
        self.edit(path, 5, [])
        self.now.return_value += 3*DAY
        main.cleanup_meals()
        self.assertFalse(self.meal(2)["opened"])
        self.assertEqual(self.client.get("/api/" + path).status_code, 200)

    def test_direct_expiry_enforced_before_sweep_and_retries_still_work(self):
        order = dict(proof="c"*64, items=[{"id": 1}])
        token = self.post("orders", **order)["token"]
        self.now.return_value += 3*DAY - 1
        self.assertTrue(self.client.get("/api/menu?token=" + token).json()["meal"]["opened"])
        self.now.return_value += 1
        self.assertEqual(self.post("receipt-meals", tokens=[token])[0]["state"], "past")
        self.assertEqual(self.client.post("/api/orders/" + token, json=order).status_code, 409)
        self.assertTrue(self.post("orders", **order)["duplicate"])
        main.cleanup_meals()
        self.assertFalse(self.meal(2)["opened"])

    def test_old_tables_survive_upgrade_restart_and_sweep(self):
        with main.db(True) as c:
            c.execute("DROP TABLE meals")
            c.execute("""CREATE TABLE meals(id INTEGER PRIMARY KEY, token TEXT UNIQUE, title TEXT,
                starts TEXT, guests INTEGER, opened INTEGER DEFAULT 1, plan TEXT, shopping TEXT DEFAULT '[]')""")
            c.executemany("INSERT INTO meals(token,title,starts,opened) VALUES(?,?,?,?)", [
                ("old", "历史空桌", "", 1), ("past", "历史预约", "2025-01-01T12:00", 1),
                ("closed", "历史截止", "", 0)])
            c.execute("PRAGMA user_version=6")
        main.init()
        main.cleanup_meals()
        self.assertTrue(self.meal(1)["opened"])
        self.assertFalse(self.meal(2)["opened"])
        self.assertFalse(self.meal(3)["opened"])
        self.now.return_value += 3*DAY
        main.init()
        main.cleanup_meals()
        for ident in (1, 2, 3):
            self.assertFalse(self.meal(ident)["opened"])
            self.assertEqual(self.meal(ident)["created_by"], "legacy")

    @patch.object(main, "MAIL", True)
    def test_manual_delete_requires_current_revision_and_removes_queue(self):
        path = self.guest()
        url = "/api/admin/meals/2?revision="
        first = self.meal(2)["revision"]
        self.edit(path, 0, [{"id": 1}])
        self.assertEqual(self.client.delete(url + str(first)).status_code, 409)
        revision = self.meal(2)["revision"]
        self.client.delete(url + str(revision)).raise_for_status()
        with main.db() as c:
            self.assertFalse(c.execute("SELECT 1 FROM notifications WHERE meal=2").fetchone())
        self.assertEqual(self.client.get("/api/" + path).status_code, 404)
