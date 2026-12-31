"""Process-local quotas for the menu's single ASGI worker."""
import math
import threading
import time
from collections import OrderedDict, deque

from fastapi import HTTPException
from fastapi.responses import JSONResponse


class RateLimited(HTTPException):
    def __init__(self, seconds, reason="操作太频繁"):
        self.seconds = max(1, math.ceil(seconds))
        super().__init__(429, f"{reason}，请在 {self.seconds} 秒后重试",
                         headers={"Retry-After": str(self.seconds)})

    def response(self):
        # Also expose the delay to the cross-origin CDN client.
        return JSONResponse({"detail": self.detail, "retryAfter": self.seconds},
                            status_code=429, headers=self.headers)


class Limits:
    def __init__(self, clock=time.monotonic, *, enabled=True):
        self.enabled = enabled
        self.clock = clock
        self.lock = threading.Lock()
        self.clear()

    def clear(self):
        with self.lock:
            self.windows = {}
            self.next_cleanup = 0

    def take(self, *rules, reason="操作太频繁"):
        """Charge all matching windows or none. Only accepted hits extend expiry."""
        if not self.enabled:
            return
        with self.lock:
            now = self.clock()
            if now >= self.next_cleanup:
                for (_, seconds), clients in self.windows.items():
                    # Clients are ordered by their last accepted request.
                    while clients and next(iter(clients.values()))[-1] <= now - seconds:
                        clients.popitem(last=False)
                self.next_cleanup = now + 60

            pending = []
            wait = 0
            for name, key, count, seconds in rules:
                clients = self.windows.setdefault((name, seconds), OrderedDict())
                hits = clients.get(key, deque())
                # Prune on commit so a rejected multi-rule request can't leave empty queues.
                if len(hits) >= count:
                    wait = max(wait, hits[-count] + seconds - now)
                pending.append((clients, key, hits, seconds))
            if wait > 0:
                raise RateLimited(wait, reason)
            for clients, key, hits, seconds in pending:
                while hits and hits[0] <= now - seconds:
                    hits.popleft()
                hits.append(now)
                clients[key] = hits
                clients.move_to_end(key)

    def opening(self, request):
        browser = request.state.visitor
        self.take(("open", browser, 3, 30), ("open", browser, 10, 3600),
                  ("open", browser, 30, 86400), ("open-ip", request.state.ip, 60, 3600),
                  reason="开桌太频繁")

    def joining(self, request):
        self.take(("join", request.state.visitor, 10, 60),
                  ("join-ip", request.state.ip, 120, 60), reason="加入饭局太频繁")

    def selection(self, member, edit):
        person = member["id"]
        rules = [("edit", person, 10, 1), ("edit", person, 180, 60)]
        if edit.ready:
            rules.append(("ready", person, 1, 3))
        if edit.alias != member["alias"]:
            rules.append(("rename", person, 10, 60))
        self.take(*rules)
