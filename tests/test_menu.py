import json
import re
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from server import main, storage

HEADERS = {"origin": "http://testserver", "x-menu": "1"}


class MenuTest(unittest.TestCase):
    def setUp(self):
        main.limits.clear()
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        for p in (
            patch.object(main, "DATA", Path(tmp.name)),
            patch.object(main, "DEMO", True),
            patch.object(main.limits, "enabled", True),
            patch.object(main, "MAIL", False),
            patch.object(storage, "client", None),
        ):
            p.start()
            self.addCleanup(p.stop)
        self.c = TestClient(main.app, headers=HEADERS)
        self.c.__enter__()
        self.addCleanup(self.c.__exit__, None, None, None)

    def login(self):
        self.assertEqual(self.c.post("/api/login", json={"password": ""}).status_code, 200)

    def test_guest_html_matches_live_menu_and_isolates_invitations(self):
        with patch.object(main, "ROOT", main.DATA):
            (main.DATA / "dist").mkdir()
            (main.DATA / "dist/index.html").write_text("<body></body>")
            for path, token in [("/?token=demo", ""), ("/i/demo", "demo")]:
                page = self.c.get(path)
                self.assertEqual(page.headers["cache-control"], "no-store")
                seed = re.search(r'id="menu-data">(.*?)</script>', page.text)
                self.assertIsNotNone(seed)
                self.assertEqual(json.loads(seed[1]), self.c.get("/api/menu?token=" + token).json())
            for path in ("/admin", "/i/no-such-invite"):
                self.assertNotIn("menu-data", self.c.get(path).text)
            special = {"quotes": ["</ScRiPt><script>alert(1)</script>&菜"]}
            with patch.object(main, "browse", return_value=special):
                page = self.c.get("/").text
                self.assertEqual(page.lower().count("<script"), 1)
                self.assertEqual(json.loads(re.search(r'id="menu-data">(.*?)</script>', page)[1]), special)

    def test_cover_hint_only_uses_trusted_cdn_thumbnails(self):
        html = '<head><script src="https://static.xiong35.cn/apps/menu/assets/index.js"></script></head>'
        name = 'a' * 32 + '.webp'
        dish = dict(featured=True, category=3, url='https://tos.xiong35.cn/apps/menu/dishes/' + name)
        data = dict(dishes=[dish], categories=[dict(id=3)])
        cover = main.guest_payload.preload_cover
        self.assertIn('https://static.xiong35.cn/apps/menu/images/480/' + name, cover(html, data))
        self.assertEqual(cover('<head></head>', data), '<head></head>')
        self.assertEqual(cover(html, {}), html)
        for bad in (dict(featured=False), dict(category=5), dict(url=dish['url'] + '" onload="x')):
            self.assertEqual(cover(html, dict(data, dishes=[{**dish, **bad}])), html)

    def test_menu_revalidates_only_the_same_current_guest_view(self):
        with patch.object(main, "ROOT", main.DATA):
            (main.DATA / "dist").mkdir()
            (main.DATA / "dist/index.html").write_text("<body></body>")
            page = self.c.get("/i/demo").text
        tag = self.c.get("/api/menu?token=demo").headers["etag"]
        self.assertIn('data-version="' + tag[3:-1] + '"', page)
        headers = {"If-None-Match": tag}
        response = self.c.get("/api/menu?token=demo", headers=headers)
        self.assertEqual(response.status_code, 304)
        self.assertEqual(response.headers["cache-control"], "no-store")
        self.assertEqual(response.content, b"")
        self.assertEqual(self.c.get("/api/menu", headers=headers).status_code, 200)
        self.assertEqual(self.c.get("/api/menu?token=invalid", headers=headers).status_code, 404)
        self.assertEqual(self.order().status_code, 200)
        changed = self.c.get("/api/menu?token=demo", headers=headers)
        self.assertEqual(changed.status_code, 200)
        self.assertNotEqual(changed.headers["etag"], tag)
        self.assertEqual(changed.json()["total"], 1)

    def test_cdn_requires_verified_build_and_live_switch(self):
        root = main.DATA / "release"
        for name in ("dist", "dist-cdn"):
            (root / name).mkdir(parents=True)
            (root / name / "index.html").write_text(name)
        switch = root / "cdn.enabled"
        with patch.object(main, "ROOT", root), patch.object(main, "DEMO", False), \
                patch.object(main, "CDN_SWITCH", switch):
            switch.touch()
            self.assertEqual(self.c.get("/").text, "dist")
            (root / ".cdn-ready").touch()
            for route in ("/", "/i/invitation"):
                response = self.c.get(route)
                self.assertEqual(response.text, "dist-cdn")
                self.assertEqual(response.headers["cache-control"], "no-store")
            self.assertEqual(self.c.get("/admin").text, "dist")
            switch.unlink()
            self.assertEqual(self.c.get("/").text, "dist")
            switch.touch()
            (root / "dist-cdn/index.html").unlink()
            self.assertEqual(self.c.get("/").text, "dist")

    def test_favicon_and_private_cache_policy(self):
        icon = self.c.get("/favicon.ico")
        self.assertEqual(icon.status_code, 200)
        self.assertEqual(icon.headers["content-type"], "image/x-icon")
        self.assertEqual(icon.content[:4], b"\x00\x00\x01\x00")
        self.assertEqual(icon.headers["cache-control"], "public, max-age=86400")
        for path in ("/api/menu", "/api/menu?token=demo", "/api/session", "/api/admin/data"):
            self.assertEqual(self.c.get(path).headers["cache-control"], "no-store", path)

    @unittest.skipUnless((main.ROOT / "dist/index.html").exists(), "run npm run build first")
    def test_only_versioned_assets_are_immutable(self):
        for path in ("/", "/admin", "/i/demo"):
            page = self.c.get(path)
            self.assertEqual(page.headers["cache-control"], "no-store", path)
        assets = re.findall(r'"/assets/([^"]+)"', page.text)
        self.assertTrue({"js", "css", "ico"}.issubset({a.split(".")[-1] for a in assets}))
        for name in assets:
            path = "/assets/" + name
            asset = self.c.get(path)
            self.assertEqual(asset.status_code, 200, path)
            self.assertEqual(asset.headers["cache-control"], "public, max-age=31536000, immutable", path)
            if name.endswith(".ico"):
                self.assertEqual(asset.content, self.c.get("/favicon.ico").content)
        missing = self.c.get("/assets/missing-12345678.js")
        self.assertEqual(missing.status_code, 404)
        self.assertNotIn("immutable", missing.headers.get("cache-control", ""))

    def test_receipt_meals(self):
        with main.db(True) as c:
            c.executemany(
                "INSERT INTO meals(token,title,starts,guests,opened) VALUES(?,?,?,4,?)",
                [("past", "旧饭局", "2000-01-01T12:00", 1),
                 ("later", "新饭局", "2099-01-01T12:00", 0),
                 ("pending", "待定", "", 1)],
            )
        path = "/api/receipt-meals"
        tokens = ["past", "later", "pending", "past", "missing"]
        self.assertCountEqual(self.c.post(path, json={"tokens": tokens}).json(), [
            dict(token="past", title="旧饭局", state="past"),
            dict(token="later", title="新饭局", state="closed"),
            dict(token="pending", title="待定", state="open"),
        ])
        self.assertEqual(self.c.get("/api/tables/pending").json()["participants"], 0)
        self.assertEqual(self.c.post(path, json={"tokens": ["past"] * 81}).status_code, 422)

    def test_same_nickname_for_table_and_kitchen(self):
        for path, digit in [("/api/orders", "1"), ("/api/tables", "2")]:
            start = {"proof":digit*64, "editor":"a"*64, "items":[{"id":1}],
                     "name":"土豆"}
            table = self.c.post(path, json=start).json()
            url = "/api/tables/"+table["token"]
            def join(key, alias=""):
                return self.c.post(url+"/join", json={"editor":key*64, "alias":alias}).json()
            self.assertEqual(join("a", "新名字")["alias"], "土豆")
            self.assertEqual(join("b", "土豆")["alias"], "土豆2")
            self.assertEqual(join("b")["alias"], "土豆2")
            self.assertEqual(self.c.get(url).json()["activity"]["alias"], "土豆2")
            with main.db() as c:
                self.assertEqual(c.execute("SELECT name FROM orders WHERE id=?", (table["id"],)).fetchone()[0], "土豆")
            saved = self.c.post(url+"/selection", json=dict(editor="a"*64, version=0,
                                mutation="3"*64, alias="豆皮", items=[{"id":1}], ready=True))
            self.assertEqual(saved.json()["alias"], "豆皮")
            self.assertEqual(self.c.get(url).json()["activity"]["alias"], "豆皮")
            with main.db() as c:
                self.assertEqual(c.execute("SELECT name FROM orders WHERE id=?", (table["id"],)).fetchone()[0], "豆皮")
            self.assertEqual(join("c", "豆"*24)["alias"], "豆"*24)
            self.assertEqual(join("d", "豆"*24)["alias"], "豆"*23+"2")

    def test_empty_alias_uses_public_ingredients(self):
        names = {i["name"] for dish in self.c.get("/api/menu").json()["dishes"]
                 for i in dish["ingredients"]}
        member = self.c.post("/api/tables/demo/join", json={"editor":"e"*64}).json()
        prefixes = json.loads(main.tables.PREFIX_FILE.read_text(encoding="utf-8"))
        self.assertEqual(len(set(prefixes)), 327)
        self.assertTrue(any(member["alias"] == p + n for p in prefixes for n in names))
        self.assertLessEqual(len(member["alias"]), 24)
        response = self.c.post("/api/tables/demo/join", json={"editor":"f"*64, "alias":"豆"*25})
        self.assertEqual(response.status_code, 422)

    def test_inactive_guest_temporarily_leaves_without_changing_the_order(self):
        self.login()
        path = "/api/tables/demo"
        who = {"editor": "a"*64}
        start = main.lifecycle.now()
        with patch.object(main.lifecycle, "now", return_value=start) as clock:
            self.c.post(path+"/join", json=who).raise_for_status()
            edit = dict(who, alias="小葱", mutation="e"*64, version=0,
                        items=[{"id": 1}], note="少放糖", ready=False)
            mine = self.c.post(path+"/selection", json=edit).json()
            before = self.c.get(path).json()
            deadline = before["meal"]["expiresAt"]
            clock.return_value += 599
            self.assertEqual(self.c.get(path).json()["participants"], 1)
            clock.return_value += 1
            away = self.c.get(path).json()
            self.assertEqual((away["participants"], away["activeIds"], away["ready"]), (0, [], 0))
            self.assertEqual(away["counts"], before["counts"])
            self.assertEqual(away["revision"], before["revision"])
            kitchen = self.c.get("/api/admin/data").json()["meals"][0]
            self.assertEqual(kitchen["participants"], [])
            self.assertEqual(kitchen["orders"][0]["note"], "少放糖")
            self.assertEqual(self.c.get("/api/menu?token=demo").json()["participants"], 0)
            self.assertEqual(self.c.post(path+"/presence", json={"editor": "b"*64}).status_code, 403)
            with patch.object(main.streams, "wake") as wake:
                self.c.post(path+"/presence", json=who).raise_for_status()
                self.c.post(path+"/presence", json=who).raise_for_status()
                wake.assert_called_once()
            self.assertEqual(self.c.get(path).json(), before)
            clock.return_value += 600
            self.assertEqual(self.c.post(path+"/join", json=who).json(), mine)
            self.assertEqual(self.c.get(path).json()["meal"]["expiresAt"], deadline)
            self.assertEqual(self.c.get(path).json()["participants"], 1)

    def test_leave_removes_only_my_presence_and_preserves_my_order(self):
        self.login()
        path = "/api/tables/demo"
        who = {"editor": "a"*64}
        self.c.post(path+"/join", json=who).raise_for_status()
        other = self.c.post(path+"/join", json={"editor": "b"*64}).json()
        mine = self.c.post(path+"/selection", json=dict(
            who, alias="小葱", mutation="e"*64, version=0,
            items=[{"id": 1}], note="少放糖", ready=True)).json()
        before = self.c.get(path).json()
        self.assertEqual((before["participants"], before["ready"]), (2, 1))
        with patch.object(main.streams, "wake") as wake:
            self.assertEqual(self.c.post(path+"/leave", json={"editor": "c"*64}).status_code, 403)
            self.c.post(path+"/leave", json=who).raise_for_status()
            self.c.post(path+"/leave", json=who).raise_for_status()
            wake.assert_called_once()
        self.assertEqual(self.c.get(path).json(),
                         dict(before, activeIds=[other["id"]], participants=1, ready=0))
        kitchen = self.c.get("/api/admin/data").json()["meals"][0]
        self.assertEqual(len(kitchen["participants"]), 1)
        self.assertEqual(kitchen["orders"][0]["note"], "少放糖")
        self.assertEqual(self.c.post(path+"/join", json=who).json(), mine)
        self.assertEqual(self.c.get(path).json(), before)

    def test_only_active_guests_count_toward_progress(self):
        path = "/api/tables/demo"
        first, second = [{"editor": key*64} for key in "ab"]
        with patch.object(main.lifecycle, "now", return_value=main.lifecycle.now()) as clock:
            self.c.post(path+"/join", json=first).raise_for_status()
            edit = dict(first, alias="豆皮", mutation="e"*64, version=0, items=[{"id": 1}], ready=True)
            self.c.post(path+"/selection", json=edit).raise_for_status()
            self.c.post(path+"/join", json=second).raise_for_status()
            clock.return_value += 590
            self.c.post(path+"/presence", json=second).raise_for_status()
            clock.return_value += 10
            table = self.c.get(path).json()
            self.assertEqual((table["ready"], table["participants"], table["total"]), (0, 1, 1))
            self.assertTrue(self.c.post(path+"/join", json=first).json()["ready"])
            table = self.c.get(path).json()
            self.assertEqual((table["ready"], table["participants"]), (1, 2))

    def test_roach_uses_table_identity_without_changing_orders(self):
        path = "/api/tables/demo"
        identity = {"editor": "a"*64}
        member = self.c.post(path+"/join", json=dict(identity, alias="小葱")).json()
        before = self.c.get(path).json()
        with patch.object(main.streams, "stomp") as broadcast:
            self.assertEqual(self.c.post(path+"/roach", json={"editor": "b"*64}).status_code, 403)
            result = self.c.post(path+"/roach", json=dict(identity, alias="冒名"))
            self.assertEqual(result.status_code, 200)
            self.assertEqual(self.c.post(path+"/roach", json=identity).status_code, 429)
            broadcast.assert_called_once_with(unittest.mock.ANY, member["id"], "小葱")
        self.assertEqual(self.c.get(path).json(), before)

    def test_shared_table_ownership_retries_and_privacy(self):
        start = {"proof":"1"*64, "editor":"a"*64, "items":[], "name":"小熊"}
        table = self.c.post("/api/tables", json=start).json()
        self.assertTrue(self.c.post("/api/tables", json=start).json()["duplicate"])
        path = "/api/tables/"+table["token"]
        def join(key):
            return self.c.post(path+"/join", json={"editor":key*64}).json()
        first, second = join("a"), join("b")
        self.assertNotEqual(first["id"], second["id"])
        self.assertEqual(join("a"), first)
        self.assertEqual(self.c.get(path).json()["participants"], 2)
        self.assertEqual(self.c.get(path).json()["total"], 0)
        def change(key="a", **patch):
            body = dict(editor=key*64, mutation="2"*64, version=0,
                        items=[{"id":1}], note="不公开的留言", alias="年糕", ready=False)
            return self.c.post(path+"/selection", json=dict(body, **patch))
        self.assertEqual(change("c").status_code, 403)
        self.assertEqual(change(items=[{"id":1},{"id":1}]).status_code,400)
        self.assertEqual(change(items=[{"id":4}]).status_code,400)
        saved = change().json()
        self.assertEqual(saved["version"], 1)
        self.assertEqual(change().json(), saved)
        self.assertEqual(change(mutation="5"*64).status_code,409)
        self.assertTrue(change("b", note="第二位", alias="汤圆").is_success)
        public = self.c.get(path)
        for private in ("第二位","不公开的留言","a"*64,"mutation","editor","note","answers"):
            self.assertNotIn(private,public.text)
        self.assertEqual(public.json()["counts"][0]["count"],2)
        self.assertEqual(public.json()["counts"][0]["aliases"], ["年糕", "汤圆"])
        self.assertEqual(self.c.get("/api/menu?token="+table["token"]).json()["counts"],
                         public.json()["counts"])
        self.assertEqual(join("b")["note"], "第二位")
        self.assertTrue(change(items=[], mutation="3"*64, version=1).is_success)
        self.assertEqual(self.c.get(path).json()["counts"][0]["count"],1)
        self.assertEqual(self.c.get(path).json()["counts"][0]["aliases"], ["汤圆"])
        self.assertEqual(join("b")["items"], [{"id":1,"answers":{}}])
        self.assertEqual(join("a")["items"],[])
        self.assertEqual(self.c.get("/api/admin/meals/"+str(table["id"])).status_code,401)

    @patch.object(main.limits, "clock", return_value=100)
    @patch.object(main, "MAIL", True)
    def test_shared_confirmation_guards_edits_and_closure(self, clock):
        self.login()
        path = "/api/tables/demo"
        identity = dict(editor="c"*64)
        self.c.post(path+"/join",json=identity)
        def edit(v, ready=True, flavor="微辣"):
            return self.c.post(path+"/selection",json=dict(
                **identity, alias="蛋挞", version=v, mutation=str(v)*64, ready=ready,
                items=[dict(id=4, answers={"辣度":[flavor]})]))
        self.assertTrue(edit(0).is_success)
        self.assertEqual(self.c.get(path).json()["ready"],1)
        before = self.data()["meals"][0]
        self.assertTrue(edit(1,False,"特辣").is_success)
        after = self.data()["meals"][0]
        self.assertEqual(before["orders"][0]["id"],after["orders"][0]["id"])
        self.assertGreater(after["revision"],before["revision"])
        self.assertEqual(self.c.get(path).json()["ready"],0)
        self.assertNotIn("特辣",self.c.get(path).text)
        self.assertIn("特辣",after["orders"][0]["items"][0]["choices"][0])
        def plan(suffix):
            return self.c.post("/api/admin/plan/1?"+suffix,json=[dict(id=4,servings=1)])
        self.assertEqual(plan("revision="+str(before["revision"])).status_code,409)
        self.assertEqual(plan("latest_order="+str(after["orders"][0]["id"])).status_code,409)
        early = edit(2)
        self.assertEqual(early.status_code, 429)
        self.assertEqual(early.headers["retry-after"], "3")
        self.assertEqual(early.json()["retryAfter"], 3)
        clock.return_value += 3
        self.assertTrue(edit(2).is_success)
        self.assertEqual(len(self.c.get("/api/admin/export").json()["notifications"]),1)
        self.assertTrue(plan("revision="+str(self.c.get(path).json()["revision"])).is_success)
        self.assertFalse(self.c.get(path).json()["meal"]["opened"])
        self.assertTrue(edit(2).is_success)
        self.assertEqual(edit(3).status_code,409)
        self.assertEqual(self.c.post(path+"/join",json={"editor":"e"*64}).status_code,409)
        self.assertTrue(self.c.post("/api/admin/meals/1",json=dict(after,opened=True)).is_success)
        clock.return_value += 3
        self.assertTrue(edit(3).is_success)

    def test_local_dev_skips_request_limits(self):
        with patch.object(main.limits, "enabled", False):
            for _ in range(12):
                self.login()
            self.assertFalse(main.limits.windows)

    def test_login_rate_limit(self):
        for _ in range(8):
            self.login()
        self.assertEqual(self.c.post("/api/login", json={"password": ""}).status_code, 429)

    @patch.object(main.limits, "clock", return_value=100)
    @patch.object(main, "MAIL", True)
    def test_opening_limits_cover_both_paths_but_not_retries(self, clock):
        def create(i):
            return self.c.post("/api/tables" if i % 2 else "/api/orders", json=dict(
                editor="e"*64, proof=f"{i:064x}", items=[] if i % 2 else [{"id": 1}]))
        for i in range(3):
            self.assertEqual(create(i).status_code, 200)
        self.assertEqual(create(3).headers["retry-after"], "30")
        self.assertTrue(create(0).json()["duplicate"])
        self.assertTrue(create(1).json()["duplicate"])
        with main.db() as c:
            self.assertEqual(c.execute("SELECT count(*) FROM meals").fetchone()[0], 4)
            self.assertEqual(c.execute("SELECT count(*) FROM notifications").fetchone()[0], 2)
        clock.return_value += 30
        self.assertEqual(create(3).status_code, 200)

    def test_last_seat_is_atomic_and_shared_with_legacy_orders(self):
        from concurrent.futures import ThreadPoolExecutor

        path = "/api/tables/demo"
        def join(i):
            return self.c.post(path+"/join", json={"editor": f"{i:064x}", "alias": "豆皮"})
        self.assertTrue(self.order().is_success)
        for i in range(28):
            self.c.cookies.clear()  # Different browsers on one IP.
            self.assertTrue(join(i).is_success)
        with ThreadPoolExecutor(max_workers=2) as pool:
            codes = list(pool.map(lambda i: join(i).status_code, (28, 29)))
        self.assertEqual(sorted(codes), [200, 409])
        self.assertEqual(self.c.get(path).json()["participants"], 30)
        self.assertEqual(self.order("2").status_code, 409)
        self.assertTrue(self.order().json()["duplicate"])
        self.assertTrue(join(0).is_success)
        with main.db(True) as c:
            c.execute("UPDATE participants SET last_seen=0 WHERE editor=?", (main.digest(f"{0:064x}"),))
        self.assertTrue(join(31).is_success)
        self.assertEqual(join(0).status_code, 409)
        self.assertEqual(self.c.get(path).json()["participants"], 30)

    @patch.object(main.limits, "clock", return_value=100)
    @patch.object(main, "MAIL", True)
    def test_selection_rename_and_ready_are_per_member(self, clock):
        path = "/api/tables/demo"
        for who in ("a", "b"):
            self.c.post(path+"/join", json={"editor": who*64, "alias": who})
        def edit(v, alias, who="a", ready=False):
            return self.c.post(path+"/selection", json=dict(
                editor=who*64, version=v, mutation=f"{v:064x}", alias=alias,
                items=[{"id": 1}], ready=ready))
        for i in range(10):
            self.assertTrue(edit(i, str(i)).is_success)
        self.assertEqual(edit(10, "9").headers["retry-after"], "1")
        self.assertEqual(edit(9, "9").json()["version"], 10)
        clock.return_value += 1
        self.assertEqual(edit(10, "新名字", ready=True).headers["retry-after"], "59")
        self.assertTrue(edit(10, "9", ready=True).is_success)
        self.assertEqual(edit(11, "9", ready=True).status_code, 429)
        self.assertTrue(edit(0, "b", "b", ready=True).is_success)
        clock.return_value += 59
        self.assertTrue(edit(11, "新名字", ready=True).is_success)
        with main.db() as c:
            self.assertEqual(c.execute("SELECT count(*) FROM notifications").fetchone()[0], 1)

    def test_join_quota_does_not_block_reconnects(self):
        url = "/api/tables/demo/join"
        for i in range(10):
            self.assertTrue(self.c.post(url, json={"editor": f"{i:064x}"}).is_success)
        self.assertEqual(self.order().status_code, 429)
        self.assertEqual(self.c.post(url, json={"editor": "f"*64}).status_code, 429)
        self.assertTrue(self.c.post(url, json={"editor": "0"*64}).is_success)

    def test_bad_invites_do_not_block_valid_ones(self):
        for i in range(40):
            self.assertEqual(self.c.get(f"/api/tables/bad{i}").status_code, 404)
        self.assertEqual(self.c.get("/api/menu?token=bad").status_code, 429)
        self.assertEqual(self.c.get("/i/bad").status_code, 429)
        self.assertTrue(self.c.get("/api/menu?token=demo").is_success)

    def test_export_limits_shared_after_auth(self):
        self.login()
        for _ in range(3):
            self.assertTrue(self.c.get("/api/admin/export").is_success)
        self.assertEqual(self.c.get("/api/admin/export.zip").status_code, 429)

    @patch.object(main.limits, "clock", return_value=100)
    def test_history_and_generic_api_limits(self, clock):
        for _ in range(40):
            self.assertTrue(self.c.post("/api/receipt-meals", json={"tokens":["demo"]}).is_success)
        limited = self.c.post("/api/receipt-meals", json={"tokens":["demo"]})
        self.assertEqual(limited.status_code, 429)
        self.assertEqual(limited.json()["retryAfter"], 60)
        self.c.cookies.clear()
        self.assertTrue(self.c.post("/api/receipt-meals", json={"tokens":["demo"]}).is_success)
        for _ in range(78):
            self.assertTrue(self.c.get("/api/session").is_success)
        blocked = self.c.get("/api/session", headers={"X-Forwarded-For": "10.0.0.1"})
        self.assertEqual(blocked.status_code, 429)
        self.assertEqual(blocked.headers["retry-after"], "1")
        clock.return_value += 1
        self.assertTrue(self.c.get("/api/session").is_success)

    def test_admin_limits_guests_and_images(self):
        self.login()
        meal = dict(title="周末聚餐", starts="2027-02-01T12:00", opened=True)
        url = "/api/admin/meals/0"
        self.assertEqual(self.c.post(url, json=dict(meal, guests=31)).status_code, 422)
        self.assertTrue(self.c.post(url, json=dict(meal, guests=30)).is_success)
        with patch.object(storage, "ticket", return_value={}) as ticket:
            for _ in range(30):
                self.assertTrue(self.c.post("/api/admin/ticket").is_success)
            self.assertEqual(self.c.post("/api/admin/ticket").status_code, 429)
            self.assertEqual(ticket.call_count, 30)
        with patch.object(storage, "finish", return_value={}) as finish:
            self.assertTrue(self.c.post("/api/admin/images/test", content=b"test").is_success)
            self.assertEqual(finish.call_count, 1)

    def data(self):
        return self.c.get("/api/admin/data").json()

    def order(self, proof="1", items=None, token="demo", **extra):
        payload = dict(proof=proof * 64, items=items or [{"id": 1}], **extra)
        return self.c.post("/api/orders/" + token, json=payload)

    def test_allergy_note_survives_removing_last_dish_until_cleared(self):
        self.login()
        path = "/api/tables/demo"
        who = dict(editor="a"*64, alias="小云")
        self.c.post(path+"/join", json=who).raise_for_status()
        for version, items, note in [(0, [{"id": 1}], "花生过敏"), (1, [], "花生过敏"), (2, [], "")]:
            edit = dict(who, items=items, note=note, ready=False, version=version,
                        mutation=str(version)*64)
            self.c.post(path+"/selection", json=edit).raise_for_status()
            for meal in (self.data()["meals"][0], self.c.get("/api/admin/meals/1").json()):
                self.assertEqual([o["note"] for o in meal["orders"]], [note] if note else [])
                if not items:
                    self.assertFalse(any(o["items"] for o in meal["orders"]))

    def test_live_menu_and_purchases_survive_new_orders_and_closure(self):
        self.login()
        self.order()
        def meal():
            return self.data()["meals"][0]

        def adjust(dish, mode, revision=None):
            if revision is None:
                revision = meal()["revision"]
            return self.c.post(f"/api/admin/menu/1/{dish}?revision={revision}",
                               json=dict(mode=mode, serving=dict(id=dish, servings=2, note="少盐")))

        self.assertTrue(adjust(1, "set").is_success)
        before = meal()
        self.assertTrue(before["opened"])
        self.assertTrue(self.order("2", [{"id": 2}]).is_success)
        self.assertEqual(adjust(2, "skip", before["revision"]).status_code, 409)
        self.assertTrue(adjust(2, "skip").is_success)
        self.assertTrue(self.order("3", [{"id": 2}]).is_success)
        self.assertEqual(meal()["excluded"], [2])
        self.assertEqual(meal()["plan"], before["plan"])
        self.assertTrue(adjust(2, "auto").is_success)
        self.assertEqual(meal()["excluded"], [])
        self.assertTrue(self.c.post("/api/admin/meals/1", json=dict(meal(), opened=False)).is_success)
        stock = dict(name="排骨", amount=500, unit="克", done=True)
        self.assertTrue(self.c.post("/api/admin/purchases/1", json=dict(stock, expected=0)).is_success)
        self.assertTrue(adjust(1, "auto").is_success)
        self.assertTrue(adjust(3, "set").is_success)
        self.assertFalse(meal()["opened"])
        self.assertEqual(meal()["shopping"], [stock])
        self.assertEqual([row["id"] for row in meal()["plan"]], [3])
        self.assertEqual(len(meal()["orders"]), 3)

    def test_concurrent_purchases_compare_only_the_same_ingredient(self):
        self.login()
        path = "/api/admin/purchases/1"
        def buy(amount, expected, done=True, name="排骨"):
            return self.c.post(path, json=dict(name=name, amount=amount, unit="克",
                                               done=done, expected=expected)).status_code
        self.assertEqual(buy(1000, 0), 200)
        self.assertEqual(buy(500, 0), 409)
        self.assertEqual(buy(200, 0, name="土豆"), 200)
        self.assertEqual(buy(None, 0), 200)
        self.assertEqual(buy(None, 0), 409)
        self.assertEqual(buy(None, None, False), 200)
        self.assertEqual(buy(1500, 1000), 200)
        self.assertEqual(buy(1000, 1000, False), 409)
        self.assertEqual({r["name"]: r["amount"] for r in self.data()["meals"][0]["shopping"]},
                         {"排骨": 1500, "土豆": 200})
        self.assertEqual(buy(500, 1500, False), 200)

    def test_old_plan_migration_preserves_omissions_and_allows_new_dishes(self):
        self.login()
        self.order(items=[{"id": 1}, {"id": 2}])
        with main.db(True) as c:
            c.execute("ALTER TABLE meals DROP COLUMN excluded")
            c.execute("UPDATE meals SET plan=?", (json.dumps([dict(id=1, servings=2)]),))
            c.execute("PRAGMA user_version=8")
        main.init()
        self.order("2", [{"id": 3}])
        main.init()
        meal = self.data()["meals"][0]
        self.assertEqual(meal["excluded"], [2])
        self.assertEqual(meal["plan"][0]["servings"], 2)

    def test_no_accounts_no_public_notes_and_retries_are_safe(self):
        self.assertEqual(self.c.get("/api/admin/data").status_code, 401)
        self.assertEqual(self.c.get("/api/admin/export").status_code, 401)
        self.assertEqual(
            self.c.post(
                "/api/login", json={"password": ""}, headers={"origin": "https://other.example"}
            ).status_code,
            403,
        )
        self.assertNotIn("memo", self.c.get("/api/menu").json()["dishes"][0])
        self.assertEqual(self.order(note="secret note").status_code, 200)
        self.assertTrue(self.order().json()["duplicate"])
        self.order("2", name="guest nickname")
        public = self.c.get("/api/menu?token=demo")
        self.assertEqual(public.json()["counts"][0]["count"], 2)
        self.assertEqual(public.json()["counts"][0]["aliases"], ["匿名客人", "guest nickname"])
        self.assertNotIn("secret note", public.text)
        self.login()
        orders = self.data()["meals"][0]["orders"]
        self.assertEqual(len(orders), 2)
        self.assertEqual(orders[1]["name"], "")
        self.assertEqual(orders[1]["note"], "secret note")
        self.assertNotIn("proof", orders[0])
        export = self.c.get("/api/admin/export").json()
        self.assertNotIn("token", export["meals"][0])
        self.assertNotIn("url", export["dishes"][0])
        self.c.post("/api/admin/logout", json={})
        self.assertEqual(self.c.get("/api/admin/data").status_code, 401)

    def test_options(self):
        self.assertEqual(self.order(items=[{"id": 4}]).status_code, 400)
        for invalid in [["微辣", "中辣"], ["无效"]]:
            self.assertEqual(
                self.order(items=[{"id": 4, "answers": {"辣度": invalid}}]).status_code, 400
            )
        self.assertEqual(
            self.order(
                items=[
                    {
                        "id": 4,
                        "answers": {
                            "辣度": ["微辣"],
                            "忌口": ["少盐", "不要葱"],
                            "备注": ["试吃"],
                        },
                    }
                ]
            ).status_code,
            200,
        )
        self.login()
        self.assertIn("备注：试吃", self.data()["meals"][0]["orders"][0]["items"][0]["choices"])

    def test_plan_counts_servings_not_votes(self):
        self.login()
        for proof in "12":
            self.order(proof, items=[{"id": 1}, {"id": 11}])
        plan = [{"id": 1, "servings": 2}, {"id": 11, "servings": 1}]
        result = self.c.post("/api/admin/plan/1", json=plan).json()
        amounts = {x["name"]: x["amount"] for x in result["shopping"]}
        self.assertEqual(amounts["排骨"], 1400)
        self.assertEqual(amounts["生姜"], 30)
        self.c.post("/api/admin/shopping/1/0", json={})
        self.assertTrue(self.data()["meals"][0]["shopping"][0]["done"])
        self.assertEqual(self.order("3").status_code, 409)
        self.c.delete("/api/admin/dishes/1")
        m = self.data()["meals"][0]
        self.assertEqual(m["orders"][0]["items"][0]["name"], "糖醋排骨")
        self.assertEqual(m["plan"][0]["name"], "糖醋排骨")

    def test_chef_plan_is_private_and_preserves_original_orders(self):
        self.login()
        self.order("1", items=[{"id": 1}, {"id": 11}], note="花生过敏")
        self.order("2", items=[{"id": 1}], name="小雨")
        before = self.data()["meals"][0]
        path = "/api/admin/plan/1?latest_order=" + str(before["orders"][0]["id"])
        first = [{"id": 1, "servings": 1}, {"id": 11, "servings": 1}]
        self.assertEqual(self.c.post(path, json=first).status_code, 200)
        changed = [
            {"id": 1, "servings": 2, "note": "单独装盘"},
            {"id": 4, "servings": 1, "answers": {"辣度": ["微辣"]}},
        ]
        self.assertEqual(self.c.post(path, json=changed).status_code, 200)
        meal = self.data()["meals"][0]
        self.assertEqual(meal["orders"], before["orders"])
        self.assertEqual([d["id"] for d in meal["plan"]], [1, 4])
        self.assertEqual(meal["plan"][0]["note"], "单独装盘")
        self.assertEqual(meal["plan"][1]["answers"], changed[1]["answers"])
        self.assertEqual(self.c.get("/api/admin/export").json()["meals"][0]["plan"], meal["plan"])
        public = self.c.get("/api/menu?token=demo")
        self.assertNotIn("单独装盘", public.text)
        self.assertNotIn("花生过敏", public.text)
        self.assertEqual(public.json()["total"], 2)
        self.assertEqual({d["id"]: d["count"] for d in public.json()["counts"]}, {1: 2, 11: 1})
        changed[0]["note"] = "a" * 301
        self.assertEqual(self.c.post(path, json=changed).status_code, 422)
        self.assertEqual(self.data()["meals"][0]["plan"], meal["plan"])

    def test_split_preparations_preserve_guest_selections_and_total_servings(self):
        self.login()
        for proof, heat in [("1", "微辣"), ("2", "特辣")]:
            item = {"id": 4, "answers": {"辣度": [heat], "忌口": ["不要葱"], "备注": ["嫩点、少油"]}}
            self.assertEqual(self.order(proof, items=[item], note="花生过敏").status_code, 200)
        original = self.data()["meals"][0]["orders"]
        options = original[0]["items"][0]["selections"]
        self.assertIn(dict(name="辣度", kind="one", values=["特辣"]), options)
        self.assertIn(dict(name="备注", kind="text", values=["嫩点、少油"]), options)
        variants = [
            dict(servings=1, answers={"辣度": ["微辣"], "忌口": ["不要葱"]}, note="小碗"),
            dict(servings=2, answers={"辣度": ["特辣"]}, note="大盘"),
        ]
        path = "/api/admin/plan/1"
        result = self.c.post(path, json=[dict(id=4, servings=3, variants=variants)])
        self.assertEqual(result.status_code, 200)
        amounts = {r["name"]: r["amount"] for r in result.json()["shopping"]}
        self.assertEqual(amounts["嫩豆腐"], 1200)
        meal = self.data()["meals"][0]
        self.assertEqual(meal["orders"], original)
        self.assertEqual(meal["plan"][0]["variants"], variants)
        self.assertEqual(meal["plan"], self.c.get("/api/admin/export").json()["meals"][0]["plan"])
        public = self.c.get("/api/menu?token=demo")
        for content in ("花生过敏", "嫩点、少油", "小碗", "variants", "selections"):
            self.assertNotIn(content, public.text)
        self.assertEqual(public.json()["counts"][0]["count"], 2)
        self.c.post("/api/admin/shopping/1/0", json={})
        variants[0]["servings"] = 2
        result = self.c.post(path, json=[dict(id=4, servings=4, variants=variants)])
        self.assertEqual(result.json()["shopping"][0]["bought"], 1200)
        result = self.c.post(path, json=[dict(id=4, servings=1, note="合做一份")])
        self.assertEqual(result.status_code, 200)
        self.assertNotIn("variants", self.data()["meals"][0]["plan"][0])

    def test_reject_bad_splits_without_changing_meal(self):
        self.login()
        original = self.data()["meals"][0]
        for invalid in [
            dict(servings=1, variants=[dict(servings=1), dict(servings=1)]),
            dict(servings=2, variants=[dict(servings=2)]),
            dict(servings=2, note="重复", variants=[dict(servings=1), dict(servings=1)]),
            dict(servings=2, variants=[dict(servings=0), dict(servings=2)]),
            dict(servings=2, variants=[dict(servings=1, note="a" * 301), dict(servings=1)]),
            dict(servings=2, variants=[dict(servings=1, answers={"备注": ["a"*121]}), dict(servings=1)]),
        ]:
            res = self.c.post("/api/admin/plan/1", json=[dict(id=4, **invalid)])
            self.assertIn(res.status_code, (400, 422))
        self.assertEqual(original, self.data()["meals"][0])

    def test_shopping_progress_and_supplement(self):
        self.login()
        def plan(n):
            return self.c.post("/api/admin/plan/1", json=[{"id":1, "servings":n}]).json()["shopping"]

        rows = plan(1)
        index = next(i for i,r in enumerate(rows) if r["name"] == "排骨")
        toggle = "/api/admin/shopping/1/" + str(index)
        self.c.post(toggle, json={})
        self.assertTrue(plan(1)[index]["done"])
        self.assertFalse(plan(2)[index]["done"])
        self.assertEqual(plan(3)[index]["bought"], 500)
        self.c.post(toggle, json={})
        self.assertTrue(plan(1)[index]["done"])
        self.assertEqual(plan(4)[index]["bought"], 1500)
        self.assertTrue(plan(2)[index]["done"])
        self.c.post(toggle, json={})
        self.assertFalse(plan(2)[index]["done"])
        self.assertIs(self.c.get("/api/menu?token=demo").json()["meal"]["opened"], False)

    def test_availability_and_late_order(self):
        self.login()
        d = self.data()["dishes"][0]
        url = "/api/admin/availability/" + str(d["id"])
        self.assertTrue(self.c.post(url, json={"active":False}).is_success)
        self.assertNotIn(d["id"], [x["id"] for x in self.c.get("/api/menu").json()["dishes"]])
        self.c.post(url, json={"active":True})
        self.assertEqual(d, self.data()["dishes"][0])
        self.order("1",items=[{"id":1}])
        result = self.c.post("/api/admin/plan/1?latest_order=0", json=[{"id":1,"servings":1}])
        self.assertEqual(result.status_code,409)
        self.assertIs(self.c.get("/api/menu?token=demo").json()["meal"]["opened"], True)

    def test_private_invite_and_category(self):
        self.login()
        r = self.c.post(
            "/api/admin/meals/0", json=dict(title="午餐", starts="2030-01-01T12:00", guests=5)
        )
        self.assertEqual(r.status_code, 200)
        m = next(m for m in self.data()["meals"] if m["title"] == "午餐")
        self.assertEqual(self.order(token="invalid").status_code, 404)
        self.assertEqual(self.order(token=m["token"]).status_code, 200)
        self.assertEqual(self.c.get("/api/menu").json()["total"], 0)
        self.assertEqual(self.c.get("/api/menu?token=" + m["token"]).json()["total"], 1)
        self.assertEqual(self.c.delete("/api/admin/categories/1").status_code, 400)
        self.c.post("/api/admin/categories/0", json={"name": "新品"})
        cat = self.data()["categories"][-1]["id"]
        self.c.post("/api/admin/dishes/0", json=dict(name="新菜", category=cat, active=False))
        self.assertNotIn("新菜", self.c.get("/api/menu").text)
        self.assertEqual(self.data()["dishes"][-1]["name"], "新菜")

    def join_diner(self, who):
        self.c.post("/api/tables/demo/join", json=dict(editor=who*64, alias=who)).raise_for_status()

    def pick_dishes(self, who, version, dishes, ready=False, note=""):
        self.c.post("/api/tables/demo/selection", json=dict(
            editor=who*64, version=version, mutation=f"{version:064x}",
            alias=who, items=dishes, ready=ready, note=note)).raise_for_status()

    def test_disabled_mail_skips_all_queue_work(self):
        self.assertFalse(main.MAIL)
        with patch.object(main.meal_mail, "fingerprint") as digest, \
                patch.object(main.meal_mail, "pending") as pending, \
                patch.object(main.meal_mail, "joined") as joined, \
                patch.object(main.meal_mail, "schedule") as schedule:
            self.join_diner("a")
            self.pick_dishes("a", 0, [{"id": 1}], True)
            self.order().raise_for_status()
            self.c.post("/api/orders", json={"proof": "b"*64, "items": [{"id": 2}]}).raise_for_status()
            main.mail_tick()
            for operation in (digest, pending, joined, schedule):
                operation.assert_not_called()
        with main.db() as c:
            self.assertEqual(c.execute("SELECT count(*) FROM notifications").fetchone()[0], 0)
            self.assertEqual(c.execute("SELECT count(*) FROM orders").fetchone()[0], 3)

    @patch.object(main, "MAIL", True)
    @patch.object(main.meal_mail, "time", return_value=100)
    @patch.object(main, "deliver")
    def test_mail_fingerprint_only_when_due_and_reordering_preserves_deadline(self, send, clock):
        self.join_diner("a")
        items = [{"id": 1}, {"id": 2}]
        with patch.object(main.meal_mail, "fingerprint", wraps=main.meal_mail.fingerprint) as digest:
            self.pick_dishes("a", 0, items)
            clock.return_value += 899
            self.pick_dishes("a", 1, items[::-1])
            main.mail_tick()
            digest.assert_not_called()
            clock.return_value += 1
            main.mail_tick()
            digest.assert_called_once()
            send.assert_called_once()
            self.pick_dishes("a", 2, [{"id": 1}])
            self.pick_dishes("a", 3, items, True)
            digest.assert_called_once()
            main.mail_tick()
            self.assertEqual(digest.call_count, 2)
            send.assert_called_once()

    @patch.object(main, "MAIL", True)
    @patch.object(main.meal_mail, "time", return_value=100)
    def test_concurrent_mail_edit_with_same_deadline_rejects_stale_result(self, clock):
        self.join_diner("a")
        self.join_diner("b")
        self.pick_dishes("a", 0, [{"id": 1}], True)
        clock.return_value += 900
        def finish_during_delivery(job):
            self.pick_dishes("b", 0, [{"id": 2}], True)
        with patch.object(main, "deliver", side_effect=finish_during_delivery):
            main.mail_tick()
        with patch.object(main, "deliver") as send:
            main.mail_tick()
            send.assert_called_once()
            self.assertEqual(len(send.call_args.args[0]["orders"]), 2)

    @patch.object(main, "MAIL", True)
    @patch.object(main.meal_mail, "time", return_value=100)
    @patch.object(main.smtplib, "SMTP_SSL")
    def test_table_mail_combines_choices_and_notes_when_everyone_ready(self, smtp, clock):
        self.join_diner("a")
        self.join_diner("b")
        self.pick_dishes("a", 0, [dict(id=4, answers={"辣度":["微辣"]})], True, "少油")
        main.mail_tick()
        smtp.assert_not_called()
        self.pick_dishes("b", 0, [dict(id=4, answers={"辣度":["中辣"]}), dict(id=1)], True)
        with patch.dict(main.os.environ, SMTP_HOST="smtp.example.com", SMTP_USER="test@example.com",
                        SMTP_PASSWORD="test", MAIL_TO="chef@example.com"):
            main.mail_tick()
            clock.return_value += 1800
            main.mail_tick()
        sender = smtp.return_value.__enter__.return_value.send_message
        sender.assert_called_once()
        message = sender.call_args.args[0]
        self.assertIn("周末家宴", message["Subject"])
        body = message.get_content()
        for part in ["大家都点好了", "2 人选菜，共 2 道菜", "麻婆豆腐 · 2 人想吃",
                     "a（辣度：微辣）", "b（辣度：中辣）", "a：少油"]:
            self.assertIn(part, body)

    @patch.object(main, "MAIL", True)
    @patch.object(main.meal_mail, "time", return_value=100)
    @patch.object(main, "deliver")
    def test_idle_mail_resets_on_edit_survives_restart_and_skips_unchanged_ready(self, send, clock):
        self.join_diner("a")
        self.pick_dishes("a", 0, [{"id": 1}])
        clock.return_value += 899
        self.pick_dishes("a", 1, [{"id": 2}])
        main.init()
        clock.return_value += 899
        main.mail_tick()
        send.assert_not_called()
        clock.return_value += 1
        main.mail_tick()
        send.assert_called_once()
        body = main.meal_mail.summary(send.call_args.args[0], "")
        self.assertIn("15 分钟", body)
        self.assertIn("番茄炒蛋", body)
        self.assertNotIn("糖醋排骨", body)
        self.pick_dishes("a", 2, [{"id": 2}], True)
        main.mail_tick()
        send.assert_called_once()
        self.pick_dishes("a", 3, [{"id": 2}], note="不要葱")
        clock.return_value += 900
        main.mail_tick()
        self.assertEqual(send.call_count, 2)
        self.assertIn("不要葱", main.meal_mail.summary(send.call_args.args[0], ""))

    @patch.object(main, "MAIL", True)
    @patch.object(main.meal_mail, "time", return_value=100)
    @patch.object(main, "deliver")
    def test_late_join_defers_immediate_mail_and_empty_table_cancels(self, send, clock):
        self.join_diner("a")
        self.pick_dishes("a", 0, [{"id": 1}], True)
        self.join_diner("b")
        main.mail_tick()
        send.assert_not_called()
        clock.return_value += 900
        main.mail_tick()
        send.assert_called_once()
        self.pick_dishes("a", 1, [{"id": 3}])
        self.pick_dishes("a", 2, [])
        clock.return_value += 900
        main.mail_tick()
        send.assert_called_once()
        self.pick_dishes("a", 3, [{"id": 1}])
        clock.return_value += 900
        main.mail_tick()
        send.assert_called_once()

    @patch.object(main, "MAIL", True)
    @patch.object(main.meal_mail, "time", return_value=100)
    def test_edit_during_delivery_keeps_new_deadline(self, clock):
        self.join_diner("a")
        self.pick_dishes("a", 0, [{"id": 1}], True)
        with patch.object(main, "deliver", side_effect=lambda job: self.pick_dishes("a", 1, [{"id": 2}])):
            main.mail_tick()
        with patch.object(main, "deliver") as send:
            main.mail_tick()
            send.assert_not_called()
            clock.return_value += 900
            main.mail_tick()
            send.assert_called_once()
            self.assertIn("番茄炒蛋", main.meal_mail.summary(send.call_args.args[0], ""))

    @patch.object(main.meal_mail, "time", return_value=100)
    @patch.object(main, "deliver", side_effect=OSError)
    @patch.object(main, "MAIL", True)
    def test_mail_stops_after_five_attempts(self, send, clock):
        self.login()
        self.order().raise_for_status()
        for delay in (0, 30, 90, 270, 810, 10000):
            clock.return_value += delay
            main.mail_tick()
        self.assertEqual(send.call_count, 5)
        self.assertEqual(self.data()["meals"][0]["mailStatus"], "failed")

    @patch.object(main, "MAIL", True)
    def test_existing_mail_migrates_only_pending_tables_once(self):
        self.order("a").raise_for_status()
        self.order("b").raise_for_status()
        self.c.post("/api/orders", json={"proof": "c"*64, "items": [{"id": 1}]}).raise_for_status()
        with main.db(True) as c:
            c.execute("DROP TABLE notifications")
            c.execute("CREATE TABLE notifications(order_id INTEGER,status TEXT)")
            c.execute("INSERT INTO notifications VALUES (1,'queued'),(2,'queued'),(3,'sent')")
            c.execute("PRAGMA user_version=5")
        main.init()
        main.init()
        with patch.object(main, "deliver") as send:
            main.mail_tick()
            main.mail_tick()
            send.assert_called_once()
            self.assertEqual(len(send.call_args.args[0]["orders"]), 2)

    @patch.object(main, "MAIL", True)
    def test_notification_retried_after_commit(self):
        self.login()
        self.assertEqual(self.order().status_code, 200)
        with patch.object(main, "deliver", side_effect=OSError):
            main.mail_tick()
        self.assertEqual(self.data()["meals"][0]["mailStatus"], "queued")
        with main.db(True) as c:
            c.execute("UPDATE notifications SET due=0")
        with patch.object(main, "deliver") as deliver:
            main.mail_tick()
            main.mail_tick()
            deliver.assert_called_once()
        self.assertEqual(self.data()["meals"][0]["mailStatus"], "sent")

    def test_homepage_opens_independent_tables_and_allows_friends(self):
        self.login()
        payload = {"proof": "a"*64, "items": [{"id": 1}], "name": "小王", "note": "我的留言"}
        from datetime import datetime, timezone

        stamp = datetime(2026, 12, 29, 3, 30, tzinfo=timezone.utc).timestamp()
        with patch.object(main.time, "time", return_value=stamp):
            first = self.c.post("/api/orders", json=payload).json()
            second = self.c.post("/api/orders", json={"proof": "b"*64, "items": [{"id": 2}]}).json()
        self.assertEqual(first["title"], "12月29日 11:30")
        self.assertEqual(first["title"], second["title"])
        self.assertNotEqual(first["token"], second["token"])
        self.assertNotIn("小王", first["title"])
        self.assertNotIn(first["token"], self.c.get("/api/menu").text)
        self.assertIsNone(self.c.get("/api/menu").json()["meal"])
        self.assertTrue(self.order("a", token=first["token"], items=[{"id": 2}]).is_success)
        public = self.c.get("/api/menu?token=" + first["token"])
        self.assertIn("小王", next(d for d in public.json()["counts"] if d["id"] == 1)["aliases"])
        self.assertNotIn("小王", self.c.get("/api/menu?token="+second["token"]).text)
        self.assertNotIn("我的留言", public.text)
        self.assertEqual(public.json()["total"], 2)
        self.assertEqual(self.c.get("/api/menu?token=" + second["token"]).json()["total"], 1)
        meals = self.data()["meals"]
        self.assertEqual(len(meals), 3)  # including the demo meal
        self.assertEqual(meals[0]["token"], second["token"])
        m = meals[1]
        self.assertEqual(m["orders"][-1]["name"], "小王")
        self.assertEqual((m["starts"], m["guests"]), ("", 0))
        url = "/api/admin/meals/" + str(m["id"])
        self.assertTrue(self.c.post(url, json=dict(m, opened=False)).is_success)
        self.assertEqual(self.order("c", token=m["token"]).status_code, 409)
        retry = self.c.post("/api/orders", json=payload).json()
        self.assertEqual(retry, dict(first, duplicate=True))
        self.assertTrue(self.c.post(url, json=dict(m, starts="2030-01-01T18:00", guests=6)).is_success)
        self.assertEqual(self.data()["meals"][1]["guests"], 6)
        self.assertTrue(self.c.post("/api/admin/meals/0", json=m).is_success)

    @patch.object(main, "MAIL", True)
    def test_invitation_retry_after_closing_is_scoped_to_one_meal(self):
        self.login()
        first = self.order("a").json()
        meal = self.data()["meals"][0]
        closed = self.c.post(f"/api/admin/meals/{meal['id']}", json=dict(meal, opened=False))
        self.assertTrue(closed.is_success)
        self.assertEqual(self.order("a").json(), dict(first, duplicate=True))
        self.assertEqual(self.order("b").status_code, 409)

        new = self.c.post("/api/orders", json={"proof": "a" * 64, "items": [{"id": 1}]}).json()
        joined = self.order("a", token=new["token"]).json()
        self.assertFalse(joined["duplicate"])
        self.assertNotIn("token", joined)
        self.assertEqual(len({first["id"], new["id"], joined["id"]}), 3)
        with main.db() as c:
            self.assertEqual(c.execute("SELECT count(*) FROM notifications").fetchone()[0], 2)

    @patch.object(main, "MAIL", True)
    def test_direct_order_atomic_retry(self):
        from concurrent.futures import ThreadPoolExecutor

        payload = {"proof": "c"*64, "items": [{"id": 4}]}
        self.assertEqual(self.c.post("/api/orders", json=payload).status_code, 400)
        self.assertEqual(self.order(token="bad-link").status_code, 404)
        payload["items"] = [{"id": 1}]
        with ThreadPoolExecutor(max_workers=3) as pool:
            results = list(pool.map(lambda _: self.c.post("/api/orders", json=payload).json(), range(3)))
        self.assertEqual(len({row["token"] for row in results}), 1)
        self.assertEqual(sum(row["duplicate"] for row in results), 2)
        with main.db() as c:
            self.assertEqual(c.execute("SELECT count(*) FROM meals").fetchone()[0], 2)
            self.assertEqual(c.execute("SELECT count(*) FROM orders").fetchone()[0], 1)
            self.assertEqual(c.execute("SELECT count(*) FROM notifications").fetchone()[0], 1)

    def test_live_mode_requires_admin_password_and_rejects_demo_invite(self):
        with tempfile.TemporaryDirectory() as path, patch.object(
            main, "DATA", Path(path)
        ), patch.object(main, "DEMO", False), patch.object(
            main, "PASSWORD", "only-for-a-test"
        ), patch.object(
            main, "ORIGIN", "https://menu.example"
        ):
            main.init()
            self.assertIsNone(self.c.get("/api/menu").json()["meal"])
            self.assertEqual(self.c.get("/api/menu?token=demo").status_code, 404)
            self.assertEqual(
                self.c.post(
                    "/api/login", json={"password": ""}, headers={"origin": "https://menu.example"}
                ).status_code,
                401,
            )

    def test_upload_ticket_and_private_object_path(self):
        self.assertEqual(self.c.post("/api/admin/ticket", json={}).status_code, 401)
        self.login()
        ticket = self.c.post("/api/admin/ticket", json={}).json()
        self.assertNotIn("url", ticket)
        r = self.c.post("/api/admin/images/" + ticket["name"], content=b"not an image")
        self.assertEqual(r.status_code, 400)
        import tos
        import base64
        import json

        client = tos.TosClientV2("test", "test", "tos-cn-shanghai.volces.com", "cn-shanghai")
        with patch.object(storage, "client", client), patch.object(
            storage, "BUCKET", "sample-bucket"
        ):
            ticket = storage.ticket()
            conditions = json.loads(base64.b64decode(ticket["fields"]["policy"]))["conditions"]
            self.assertIn({"key": "apps/menu/incoming/" + ticket["name"]}, conditions)
            self.assertIn(["content-length-range", 1, storage.LIMIT], conditions)
