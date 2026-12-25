"""cached_response: reuses a payload, keyed on parameters, never on the caller."""
import asyncio
import fnmatch
import inspect
from datetime import date

from app.core import cache as cache_module
from app.core.cache import cache, cached_response, invalidate_observation_caches


def test_reuses_the_answer_for_the_same_parameters_only():
    calls = []

    @cached_response("probe")
    async def endpoint(hazard: str = "x", db=None, _user=None):
        calls.append(hazard)
        return {"hazard": hazard, "n": len(calls)}

    async def run():
        a = await endpoint(hazard="drought", db=object(), _user="ali")
        b = await endpoint(hazard="drought", db=object(), _user="sara")  # other caller, same answer
        c = await endpoint(hazard="flood", db=object(), _user="ali")
        return a, b, c

    a, b, c = asyncio.run(run())
    assert a == b and calls == ["drought", "flood"]
    assert c["hazard"] == "flood"


def test_keeps_the_signature_fastapi_reads():
    @cached_response("sig")
    async def endpoint(hazard: str = "x", db=None, _user=None):
        return {}

    assert list(inspect.signature(endpoint).parameters) == ["hazard", "db", "_user"]


def test_an_analytics_cycle_clears_it():
    calls = []

    @cached_response("probe2")
    async def endpoint(db=None):
        calls.append(1)
        return {"n": len(calls)}

    asyncio.run(endpoint(db=None))
    invalidate_observation_caches()
    asyncio.run(endpoint(db=None))
    assert len(calls) == 2
    cache.clear()


def test_an_expired_answer_is_served_at_once_and_refreshed_behind(monkeypatch):
    import contextlib

    import app.db.database as database

    @contextlib.asynccontextmanager
    async def fake_session():
        yield "background-session"

    monkeypatch.setattr(database, "AsyncSessionLocal", fake_session)
    seen = []

    @cached_response("swr", ttl=0.0)  # expires immediately, stays servable
    async def endpoint(db=None):
        seen.append(db)
        return {"n": len(seen)}

    async def run():
        first = await endpoint(db="request-session")
        second = await endpoint(db="request-session")  # stale: no waiting
        await asyncio.sleep(0.05)  # let the background refresh finish
        return first, second

    first, second = asyncio.run(run())
    assert first == {"n": 1} and second == {"n": 1}
    # The refresh ran on its own session, not the finished request's.
    assert seen == ["request-session", "background-session"]
    cache.clear()


class FakeRedis:
    def __init__(self):
        self.data = {}

    async def get(self, key):
        return self.data.get(key)

    async def set(self, key, value, ex=None):
        self.data[key] = value

    async def delete(self, *keys):
        for key in keys:
            self.data.pop(key, None)

    async def scan_iter(self, match=None, count=None):
        for key in [k for k in self.data if fnmatch.fnmatch(k, match)]:
            yield key


def test_a_cold_process_uses_the_shared_answer_until_ingestion_clears_it(monkeypatch):
    fake, calls = FakeRedis(), []
    monkeypatch.setattr(cache_module, "_redis_client", lambda: fake)

    @cached_response("shared")
    async def endpoint(db=None):
        calls.append(1)
        return {"day": date(2026, 12, 25), "n": len(calls)}

    async def run():
        await endpoint(db=None)
        cache.clear()  # what a new instance starts with
        warm = await endpoint(db=None)
        await cache_module.invalidate_after_ingestion()
        return warm, await endpoint(db=None)

    warm, after = asyncio.run(run())
    assert warm == {"day": "2026-12-25", "n": 1} and after["n"] == 2


def test_an_unreachable_redis_is_a_miss_and_is_not_retried_at_once(monkeypatch):
    from app.core.config import settings

    monkeypatch.setattr(settings, "REDIS_URL", "redis://127.0.0.1:1")
    monkeypatch.setattr(cache_module, "_redis_down_until", 0.0)

    async def run():
        assert await cache_module.cache_get("x") is None
        assert cache_module._redis_client() is None  # backing off
        await cache_module.cache_set("x", 1, 10)
        await cache_module.cache_delete("x*")

    asyncio.run(run())


def test_alerts_style_answers_are_never_served_past_their_ttl():
    calls = []

    @cached_response("no-stale", ttl=0.0, stale_for=0.0)
    async def endpoint(db=None):
        calls.append(1)
        return {"n": len(calls)}

    asyncio.run(endpoint(db=object()))
    assert asyncio.run(endpoint(db=object())) == {"n": 2}


def test_an_officers_key_changes_with_the_officer_and_the_assignment():
    from types import SimpleNamespace

    from app.api.v1.endpoints.officer import _cache_key

    ali, sara = SimpleNamespace(id="u1"), SimpleNamespace(id="u2")
    assert len({_cache_key(ali, "map", ["1"]), _cache_key(sara, "map", ["1"]), _cache_key(ali, "map", ["1", "2"])}) == 3
