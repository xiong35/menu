import asyncio
import json
import unittest
from types import SimpleNamespace

from server.tables import Streams


class StreamTest(unittest.IsolatedAsyncioTestCase):
    async def test_connection_caps_and_release_even_if_sending_fails(self):
        streams = Streams()
        request = SimpleNamespace(client=SimpleNamespace(host="wifi"))
        scope = {"type": "http", "asgi": {"spec_version": "2.4"}}
        sent = []

        async def send(message):
            sent.append(message)

        async def fail(message):
            self.assertEqual(streams.total, 1)
            raise RuntimeError("connection dropped")

        for total, local in [(80, 80), (400, 1)]:
            streams.total = total
            streams.connections = {"wifi": local}
            sent.clear()
            await streams.response(request, 1, None)(scope, None, send)
            self.assertEqual(sent[0]["status"], 429)
            self.assertEqual(streams.total, total)
            self.assertEqual(streams.connections["wifi"], local)
        streams.total = 0
        streams.connections.clear()
        with self.assertRaises(RuntimeError):
            await streams.response(request, 1, None)(scope, None, fail)
        self.assertEqual(streams.total, 0)
        self.assertFalse(streams.connections)

    async def test_snapshot_is_scoped_and_cleans_up_after_disconnect(self):
        async def connected():
            return False

        ops = SimpleNamespace(allowed=lambda host: True)
        request = SimpleNamespace(
            app=SimpleNamespace(state=SimpleNamespace(ops=ops)),
            client=None,
            is_disconnected=connected,
        )
        streams = Streams()
        summary = {"revision": 3, "total": 1}
        response = streams.response(request, 1, lambda: summary.copy())
        self.assertEqual(response.headers["x-accel-buffering"], "no")
        self.assertEqual(response.media_type, "text/event-stream")
        body = response.body_iterator
        try:
            first = await body.__anext__()
            self.assertTrue(first.startswith("id: 3\ndata: "))
            streams.stomp(2, 7, "其他桌")
            streams.stomp(1, 8, "小葱")
            notice = await asyncio.wait_for(body.__anext__(), 2)
            self.assertTrue(notice.startswith("event: roach\ndata: "))
            self.assertEqual(json.loads(notice.split("data: ")[1]), {"actor": 8, "alias": "小葱"})
            self.assertEqual(await body.__anext__(), ": ping\n\n")
            summary.update(revision=4, total=2)
            update = asyncio.create_task(body.__anext__())
            await asyncio.sleep(0)
            streams.wake(2)
            self.assertFalse(next(iter(streams.listeners[1])).is_set())
            streams.wake(1)
            event = await asyncio.wait_for(update, 2)
            self.assertEqual(json.loads(event.split("data: ")[1]), summary)
            # A different roster with the same order revision still needs a frame.
            summary.update(activeIds=[2])
            update = asyncio.create_task(body.__anext__())
            await asyncio.sleep(0)
            streams.wake(1)
            event = await asyncio.wait_for(update, 2)
            self.assertEqual(json.loads(event.split("data: ")[1]), summary)
        finally:
            await body.aclose()
        self.assertFalse(streams.listeners)
