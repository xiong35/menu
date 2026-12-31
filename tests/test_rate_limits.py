import unittest
from types import SimpleNamespace

from server.rate_limits import Limits, RateLimited


class LimitsTest(unittest.TestCase):
    def setUp(self):
        self.now = 0
        self.limits = Limits(lambda: self.now)
        self.state = SimpleNamespace(visitor="guest", ip="wifi")
        self.request = SimpleNamespace(state=self.state)

    def test_hour_day_and_cleanup_of_inactive_guests(self):
        for hour in range(3):
            for i in range(10):
                self.now = hour * 3600 + i * 30
                self.limits.opening(self.request)
            with self.assertRaises(RateLimited) as blocked:
                self.limits.opening(self.request)
            expires = (hour + 1) * 3600 if hour < 2 else 86400
            self.assertEqual(blocked.exception.seconds, expires - self.now)
        self.now += 86400  # Last successful opening, not just the first, must have expired.
        self.limits.take(("other", "another", 1, 1))
        self.assertFalse(any("guest" in clients or "wifi" in clients
                             for clients in self.limits.windows.values()))
        self.limits.opening(self.request)

    def test_ip_quota_survives_new_cookie_and_does_not_charge_failed_attempts(self):
        for i in range(60):
            self.state.visitor = str(i)
            self.limits.opening(self.request)
        self.state.visitor = "new"
        for _ in range(4):
            with self.assertRaises(RateLimited):
                self.limits.opening(self.request)
        self.state.ip = "other"
        self.limits.opening(self.request)
