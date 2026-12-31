import io
import json
import sqlite3
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch, Mock

from fastapi.testclient import TestClient

from server import main, storage


class PantryTests(unittest.TestCase):
    def setUp(self):
        main.limits.clear()
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        for p in (
            patch.object(main, "DATA", self.root),
            patch.object(main, "DEMO", True),
            patch.object(main, "MAIL", False),
            patch.object(storage, "client", None),
        ):
            p.start()
            self.addCleanup(p.stop)
        self.c = TestClient(main.app, headers={"origin": "http://testserver", "x-menu": "1"})
        self.c.__enter__()
        self.addCleanup(self.c.__exit__, None, None, None)
        self.assertEqual(self.c.get("/api/admin/export.zip").status_code, 401)
        self.assertEqual(
            self.c.post("/api/admin/ingredients/0", json={"name": "盐"}).status_code, 401
        )
        self.c.post("/api/login", json={"password": ""}).raise_for_status()

    def data(self):
        return self.c.get("/api/admin/data").json()

    def test_v1_migration_and_snapshots(self):
        with main.db(True) as c:
            c.execute("PRAGMA user_version=1")
            c.execute("DROP TABLE ingredients")
            for row in c.execute("SELECT * FROM dishes").fetchall():
                d = json.loads(row["data"])
                for item in d["ingredients"]:
                    item.pop("id")
                c.execute("UPDATE dishes SET data=? WHERE id=?", (json.dumps(d), row["id"]))
        main.init()
        main.init()
        ribs = [i for i in self.data()["ingredients"] if i["name"] == "排骨"]
        self.assertEqual(len(ribs), 1)
        self.assertEqual(len(ribs[0]["dishes"]), 2)
        self.c.post(
            "/api/orders/demo", json={"items": [{"id": 1}], "proof": "b" * 64}
        ).raise_for_status()
        self.c.post("/api/admin/plan/1", json=[{"id": 1, "servings": 1}]).raise_for_status()
        endpoint = "/api/admin/ingredients/" + str(ribs[0]["id"])
        self.assertEqual(self.c.delete(endpoint).status_code, 409)
        self.c.post(endpoint, json={"name": "猪肋排", "unit": "千克"}).raise_for_status()
        data = self.data()
        recipe = data["dishes"][0]["ingredients"][0]
        self.assertEqual((recipe["name"], recipe["amount"], recipe["unit"]), ("猪肋排", 500, "克"))
        meal = data["meals"][0]
        for item in [meal["orders"][0]["items"][0], meal["plan"][0]]:
            self.assertEqual(item["ingredients"][0]["name"], "排骨")
        self.assertEqual(meal["shopping"][0]["name"], "排骨")

    def test_ingredient_lifecycle(self):
        api = "/api/admin/ingredients/"
        item = self.c.post(api + "0", json={"name": "莲藕", "unit": "节"}).json()
        self.assertEqual(self.c.post(api + "0", json={"name": " 莲藕 "}).status_code, 409)
        self.c.delete(api + str(item["id"])).raise_for_status()
        d = self.data()["dishes"][0]
        d["ingredients"].append({"name": "玉米", "amount": 2, "unit": "根"})
        self.c.post("/api/admin/dishes/1", json=d).raise_for_status()
        data = self.data()
        self.assertTrue(
            any(i["name"] == "玉米" and i["unit"] == "根" for i in data["ingredients"])
        )
        d["ingredients"].append({"name": "玉米", "unit": "根"})
        self.assertEqual(self.c.post("/api/admin/dishes/1", json=d).status_code, 400)

    @patch.object(main, "MAIL", True)
    def test_export_zip(self):
        raw = b"RIFF1234WEBPtest"
        name = "1" * 32 + ".webp"
        (self.root / "pictures" / name).write_bytes(raw)
        dish = self.data()["dishes"][0]
        dish.update(image=name, memo="私人备注")
        self.c.post("/api/admin/dishes/1", json=dish).raise_for_status()
        self.c.post(
            "/api/orders/demo", json={"items": [{"id": 1}], "proof": "a" * 64, "note": "客人留言"}
        ).raise_for_status()
        self.c.post("/api/admin/plan/1", json=[{"id": 1, "servings": 1}]).raise_for_status()
        self.c.post("/api/admin/shopping/1/0", json={}).raise_for_status()
        r = self.c.get("/api/admin/export.zip")
        r.raise_for_status()
        with zipfile.ZipFile(io.BytesIO(r.content)) as archive:
            self.assertIsNone(archive.testzip())
            for source_name in ("Art.tsx", "DishIllustration.tsx", "Photo.tsx"):
                art = Path(__file__).resolve().parents[1] / "src" / source_name
                self.assertEqual(archive.read("illustrations/" + source_name), art.read_bytes())
            self.assertEqual(archive.read("pictures/" + name), raw)
            snapshot = json.loads(archive.read("menu.json"))
            self.assertNotIn("token", snapshot["meals"][0])
            self.assertNotIn("url", snapshot["dishes"][0])
            self.assertEqual(snapshot["dishes"][0]["memo"], "私人备注")
            self.assertTrue(snapshot["meals"][0]["shopping"][0]["done"])
            self.assertEqual(snapshot["meals"][0]["orders"][0]["note"], "客人留言")
            self.assertEqual(len(snapshot["notifications"]), 1)
            self.assertTrue(snapshot["ingredients"])
            self.assertEqual(json.loads(archive.read("manifest.json"))["orders"], 1)
            path = archive.extract("menu.db", self.root / "check")
            con = sqlite3.connect(path)
            self.assertEqual(con.execute("PRAGMA integrity_check").fetchone()[0], "ok")
            self.assertFalse(con.execute("SELECT * FROM sessions").fetchall())
            self.assertNotEqual(con.execute("SELECT token FROM meals").fetchone()[0], "demo")
            con.close()
        self.assertEqual(self.data()["meals"][0]["token"], "demo")
        (self.root / "pictures" / name).unlink()
        self.assertEqual(self.c.get("/api/admin/export.zip").status_code, 502)
        tos = Mock()
        tos.get_object.return_value.content_length = len(raw)
        tos.get_object.return_value.read.return_value = raw
        with patch.object(storage, "client", tos):
            packed = self.c.get("/api/admin/export.zip")
            packed.raise_for_status()
            self.assertEqual(
                zipfile.ZipFile(io.BytesIO(packed.content)).read("pictures/" + name), raw
            )
            tos.get_object.assert_called_once_with(storage.BUCKET, storage.path(name))
