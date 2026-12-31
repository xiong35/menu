import asyncio
import json
import unittest
from types import SimpleNamespace

from server.tables import Streams


class StreamTest(unittest.IsolatedAsyncioTestCase):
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
            summary.update(revision=4, total=2)
            update = asyncio.create_task(body.__anext__())
            await asyncio.sleep(0)
            streams.wake(2)
            self.assertFalse(next(iter(streams.listeners[1])).is_set())
            streams.wake(1)
            event = await asyncio.wait_for(update, 2)
            self.assertEqual(json.loads(event.split("data: ")[1]), summary)
        finally:
            await body.aclose()
        self.assertFalse(streams.listeners)
