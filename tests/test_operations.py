import io
import json
import os
import socket
import sqlite3
import tempfile
import unittest
import zipfile
from contextlib import closing
from pathlib import Path
from unittest.mock import Mock, patch

import tos
from fastapi.testclient import TestClient
from server import backups, main, operations, storage


class OperationsTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name)
        self.sock = str(self.path / "ops.sock")
        for p in (
            patch.dict(os.environ, MENU_CONTROL_SOCKET=self.sock, MENU_VPN_CIDR="10.10.0.0/16",
                       TOS_BACKUP_BUCKET=""),
            patch.object(main, "DATA", self.path),
            patch.object(main, "DEMO", True),
            patch.object(main, "MAIL", False),
            patch.object(storage, "client", None),
        ):
            p.start()
            self.addCleanup(p.stop)
        main.limits.clear()
        self.c = TestClient(main.app, headers={"origin": "http://testserver", "x-menu": "1"})
        self.c.__enter__()
        self.addCleanup(self.c.__exit__, None, None, None)
        self.ops = main.app.state.ops

    def send(self, action, **fields):
        with socket.socket(socket.AF_UNIX) as channel:
            channel.settimeout(4)
            channel.connect(self.sock)
            channel.sendall(json.dumps(dict(action=action, **fields)).encode() + b"\n")
            with channel.makefile("rb") as f:
                return json.loads(f.readline())

    def restart(self):
        return operations.Operations(self.path, main.business_data, "")

    @patch.object(main.limits, "clock", return_value=100)
    def test_offline_password_and_visits(self, clock):
        self.assertEqual(self.c.get("/").status_code, 200)
        self.c.get("/i/demo")
        self.assertEqual(self.send("summary")["views"][-1], 1)
        clock.return_value += 5
        self.c.get("/")
        self.c.get("/admin")
        self.c.get("/api/menu")
        self.assertEqual(self.send("summary")["views"][-1], 2)
        self.assertEqual(self.send("summary")["visitors"], [1,1,1])
        self.assertEqual(self.c.post("/api/login", json={"password": ""}).status_code, 200)
        self.assertIn("error", self.send("password", password="short"))
        self.assertTrue(self.send("password", password="很长的密码-123456789")["managed"])
        self.assertEqual(self.c.get("/api/admin/data").status_code, 401)
        self.assertEqual(self.c.post("/api/login", json={"password": ""}).status_code, 401)
        self.assertEqual(self.c.post("/api/login", json={"password": "很长的密码-123456789"}).status_code, 200)
        self.send("logout")
        self.assertFalse(self.c.get("/api/session").json()["admin"])
        self.send("mode", mode="maintenance")
        self.assertTrue(self.ops.allowed("10.10.0.1"))
        self.assertEqual(self.c.get("/", headers={"X-Forwarded-For":"10.10.0.1"}).status_code, 503)
        self.send("mode", mode="offline")
        self.assertFalse(self.ops.allowed("10.10.0.1"))
        self.assertEqual(self.c.get("/api/menu").status_code, 503)
        self.assertEqual(self.restart().mode, "offline")
        self.send("mode", mode="online")
        self.assertEqual(self.c.get("/api/menu").status_code, 200)
        self.assertEqual(self.c.post("/api/apps", json={"action":"logout"}).status_code, 404)

    def test_snapshot_trigger_and_separate_visits(self):
        signal = self.path / "snapshot.request"
        with patch.dict(os.environ, MENU_PUBLIC_SNAPSHOT="1"):
            self.assertEqual(self.c.get("/api/menu").json()["meal"], None)
            self.assertEqual(self.send("summary")["views"][-1], 0)
            self.assertEqual(self.c.post("/api/visit").status_code, 204)
            self.assertIn("menu_visit", self.c.cookies)
            self.assertEqual(self.send("summary")["views"][-1], 1)
            self.assertFalse(signal.exists())
            self.assertIsNotNone(self.send("sync")["snapshot"])
            self.assertTrue(signal.exists())
            signal.unlink()
            self.c.post("/api/login", json={"password": ""})
            self.assertEqual(self.c.post("/api/admin/quotes/0", json={"text":"新文案","active":True}).status_code, 200)
            self.assertTrue(signal.exists())
            signal.unlink()
            self.send("mode", mode="offline")
            self.assertTrue(signal.exists())
            self.assertEqual(self.c.get("/").status_code, 503)
            self.assertEqual(self.c.post("/api/visit").status_code, 503)

    def test_backup_restore_and_interval(self):
        self.c.post("/api/login", json={"password": ""})
        self.c.post("/api/orders/demo", json={"proof":"1"*64,"items":[{"id":1}]})
        image = "a" * 32 + ".webp"
        with main.db(True) as db:
            dish = json.loads(db.execute("SELECT data FROM dishes WHERE id=1").fetchone()[0])
            dish["image"] = image
            db.execute("UPDATE dishes SET data=? WHERE id=1", (json.dumps(dish),))
        saved = self.send("summary")["backup"]
        self.assertEqual((saved["days"], saved["images"], saved["ready"]), (15, False, False))
        self.assertIn("error", self.send("schedule", enabled=True, days=0, images=True))
        client = Mock()
        self.ops.store = backups.Store(client,"test-private")
        with patch.object(storage, "client", Mock()) as media, patch.object(storage, "BUCKET", "sample"), patch.object(storage, "ENDPOINT","tos-cn-shanghai.volces.com"):
            self.assertTrue(self.ops.run_backup())
            media.get_object.assert_not_called()
            content = client.put_object.call_args.kwargs
            self.assertEqual(content["server_side_encryption"], "AES256")
            self.assertEqual(content["acl"], tos.ACLType.ACL_Private)
            with zipfile.ZipFile(io.BytesIO(content["content"])) as archive:
                self.assertIsNone(archive.testzip())
                info = json.loads(archive.read("manifest.json"))["pictures"][0]
                self.assertEqual(info["url"], "https://sample.tos-cn-shanghai.volces.com/apps/menu/dishes/" + image)
                self.assertFalse(any(n.startswith("pictures/") for n in archive.namelist()))
                with closing(sqlite3.connect(":memory:")) as restored:
                    restored.executescript(archive.read("menu.sql").decode())
                    self.assertEqual(restored.execute("PRAGMA user_version").fetchone()[0], 9)
                    self.assertEqual(restored.execute("SELECT COUNT(*) FROM sessions").fetchone()[0],0)
                    self.assertEqual(restored.execute("SELECT token FROM meals").fetchone()[0],"demo")
                    self.assertEqual(restored.execute("SELECT COUNT(*) FROM orders").fetchone()[0],1)
                    self.assertEqual(restored.execute("PRAGMA integrity_check").fetchone()[0],"ok")
        self.assertFalse(list(self.path.rglob("*.zip")))
        second = self.restart()
        second.store = self.ops.store
        due = second.summary()["backup"]["due"]
        with patch.object(operations.time, "time", return_value=due-1):
            self.assertFalse(second.run_backup())
        self.send("schedule", enabled=True, days=15, images=True)
        raw = b"RIFF1234WEBPtest"
        (self.path/"pictures"/image).write_bytes(raw)
        with patch.object(operations.time, "time", return_value=due):
            self.assertTrue(second.run_backup())
        with zipfile.ZipFile(io.BytesIO(client.put_object.call_args.kwargs["content"])) as archive:
            self.assertEqual(archive.read("pictures/"+image),raw)
        file = second.summary()["backup"]["history"][0]["filename"]
        self.assertIn("error",self.send("download",filename="../outside"))
        self.ops.store = backups.Store(tos.TosClientV2("test","test","tos-cn-shanghai.volces.com","cn-shanghai"),"test-private")
        url = self.send("download",filename=file)["url"]
        self.assertTrue(url.startswith("https://test-private."))
        self.assertIn("X-Tos-Expires=300",url)
        self.assertIn(file,url)

    def test_private_bucket_and_managed_only_bootstrap(self):
        env = dict(TOS_BACKUP_BUCKET="private-store", TOS_BACKUP_ACCESS_KEY="test",
                   TOS_BACKUP_SECRET_KEY="test", TOS_BACKUP_ENDPOINT="tos-cn-shanghai.volces.com",
                   TOS_BACKUP_REGION="cn-shanghai")
        with patch.dict(os.environ, **env):
            with patch.object(storage, "BUCKET", "private-store"), \
                    patch.dict(os.environ, TOS_ACCESS_KEY="test", TOS_SECRET_KEY="test"), self.assertRaises(ValueError):
                backups.configured_store()
            store = backups.configured_store()
            link = store.download("menu-20261228-000000-" + "0"*24 + ".zip")
            self.assertTrue(link.startswith("https://private-store.tos-cn-shanghai.volces.com/backups/menu/"))
        self.assertFalse(self.ops.verify("", "", False))
        self.assertFalse(self.ops.verify("old", "", False))
        self.send("password",password="test-password-next")
        self.assertFalse(self.ops.verify("test-password-before", "test-password-before", False))
        self.assertTrue(self.restart().verify("test-password-next", "", False))

    def test_multipart_abort_manual_and_disable(self):
        client = Mock()
        self.ops.store = backups.Store(client, "private")
        self.send("schedule", enabled=False, days=3, images=True)
        self.assertFalse(self.ops.run_backup())
        with patch.object(backups, "PART", 1024):
            client.upload_part.side_effect = OSError()
            self.send("backup", images=False)
            self.assertTrue(self.ops.job_lock.acquire(timeout=5))
            self.ops.job_lock.release()
            client.abort_multipart_upload.assert_called_once()
            client.complete_multipart_upload.assert_not_called()
            self.assertFalse(self.ops.summary()["backup"]["history"])
            client.upload_part.side_effect = None
            self.send("backup", images=False)
            self.assertTrue(self.ops.job_lock.acquire(timeout=5))
            self.ops.job_lock.release()
            client.complete_multipart_upload.assert_called_once()
            saved = self.ops.summary()["backup"]
            self.assertTrue(saved["history"][0]["manual"])
            self.assertFalse(saved["due"])
            self.assertFalse(saved["failed"])
