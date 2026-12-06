"""cached_response: reuses a payload, keyed on parameters, never on the caller."""
import asyncio
import inspect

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
