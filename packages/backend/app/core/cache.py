# packages/backend/app/core/cache.py
"""Response cache: process memory first, then Redis when there is one.

Memory (`TTLCache`) is per instance and dies with it. Redis (`REDIS_URL`) is
shared, so a cold serverless instance finds the answers another one computed,
and the ingestion job can clear them from outside the API process.

Redis is optional. When it is unset or unreachable every Redis call is a miss,
it is not tried again for REDIS_RETRY_SECONDS, and the API works from memory
alone. Clearing Redis does not reach the memory of other running instances:
those hold an answer until its TTL ends. Anything that must be consistent
across instances belongs in Postgres, not here.
"""
from __future__ import annotations

import asyncio
import functools
import json
import logging
import time
from dataclasses import dataclass
from typing import Any, Awaitable, Callable, Optional, TypeVar

T = TypeVar("T")

logger = logging.getLogger(__name__)


@dataclass
class _Entry:
    value: Any
    expires_at: float
    # Until when an expired value may still be served while a fresh one is
    # computed in the background (see cached_response). Defaults to expiry.
    stale_until: float = 0.0


class TTLCache:
    """Async-safe cache keyed by string, with a per-entry expiry."""

    def __init__(self, default_ttl: float = 300.0, max_entries: int = 256):
        self._store: dict[str, _Entry] = {}
        self._locks: dict[str, asyncio.Lock] = {}
        self._default_ttl = default_ttl
        self._max_entries = max_entries

    def get(self, key: str) -> Optional[Any]:
        entry = self._store.get(key)
        if entry is None:
            return None
        now = time.monotonic()
        if entry.expires_at <= now:
            if entry.stale_until <= now:
                self._store.pop(key, None)
            return None
        return entry.value

    def get_stale(self, key: str) -> Optional[Any]:
        """An expired value still inside its stale window, else None."""
        entry = self._store.get(key)
        if entry is None or entry.stale_until <= time.monotonic():
            return None
        return entry.value

    def set(
        self, key: str, value: Any, ttl: Optional[float] = None, stale_for: float = 0.0
    ) -> None:
        if len(self._store) >= self._max_entries:
            self._evict_expired()
            if len(self._store) >= self._max_entries:
                # Still full: drop whatever expires soonest. Crude, but this
                # cache holds tens of entries in practice, not thousands.
                oldest = min(self._store, key=lambda k: self._store[k].expires_at)
                self._store.pop(oldest, None)
        expires_at = time.monotonic() + (ttl if ttl is not None else self._default_ttl)
        self._store[key] = _Entry(
            value=value, expires_at=expires_at, stale_until=expires_at + stale_for
        )

    async def get_or_set(
        self,
        key: str,
        factory: Callable[[], Awaitable[T]],
        ttl: Optional[float] = None,
    ) -> T:
        """Return the cached value, computing it at most once concurrently.

        The per-key lock matters for the expensive entries: without it, N
        simultaneous cold requests for the region geometry would each fire
        their own Earth Engine export.
        """
        hit = self.get(key)
        if hit is not None:
            return hit

        lock = self._locks.setdefault(key, asyncio.Lock())
        async with lock:
            # Re-check: another coroutine may have filled it while we waited.
            hit = self.get(key)
            if hit is not None:
                return hit
            value = await factory()
            self.set(key, value, ttl)
            return value

    def invalidate(self, key: str) -> None:
        self._store.pop(key, None)

    def invalidate_prefix(self, prefix: str) -> None:
        """Drop a whole family of keys, e.g. everything derived from
        observations after an ingestion run."""
        for key in [k for k in self._store if k.startswith(prefix)]:
            self._store.pop(key, None)

    def clear(self) -> None:
        self._store.clear()

    def _evict_expired(self) -> None:
        now = time.monotonic()
        for key in [
            k for k, v in self._store.items() if max(v.expires_at, v.stale_until) <= now
        ]:
            self._store.pop(key, None)

    @property
    def size(self) -> int:
        return len(self._store)


# TTLs reflect how fast each thing can actually change.
#
# Observations only change when the pipeline runs (nightly), so a short TTL on
# derived aggregates costs little and bounds staleness after a manual run.
# Boundaries change essentially never, so they are cached for the process
# lifetime in practical terms.
# Ten minutes, not two: observations change once a day (the nightly
# ingestion), and every expiry made the next page load pay the full cold cost
# of these aggregates (several seconds each against the remote database).
# The analytics cycle clears them when it runs in-process (run-cycle).
OVERVIEW_TTL = 600.0
CATALOG_TTL = 300.0
GEOMETRY_TTL = 86_400.0

# One shared instance; prefixes keep the namespaces apart.
cache = TTLCache(default_ttl=OVERVIEW_TTL)

OBSERVATION_PREFIX = "obs:"
#: Alerts change when an operator acts, not only when a cycle runs.
ALERTS_PREFIX = OBSERVATION_PREFIX + "alerts:"
#: One officer's own views: officer:{user id}:...
OFFICER_PREFIX = "officer:"


# ---------------------------------------------------------------- Redis
REDIS_NAMESPACE = "geovision:"
REDIS_TIMEOUT_SECONDS = 5.0
REDIS_RETRY_SECONDS = 60.0

_redis: Any = None
_redis_loop: Any = None
_redis_down_until = 0.0


def _redis_client() -> Any:
    """The shared client, or None when Redis is unset or recently failed."""
    global _redis, _redis_loop
    from app.core.config import settings

    if not settings.REDIS_URL or time.monotonic() < _redis_down_until:
        return None
    loop = asyncio.get_running_loop()
    if _redis is None or _redis_loop is not loop:  # connections belong to one loop
        import redis.asyncio as redis_asyncio

        _redis = redis_asyncio.from_url(
            settings.REDIS_URL, decode_responses=True,
            socket_connect_timeout=REDIS_TIMEOUT_SECONDS, socket_timeout=REDIS_TIMEOUT_SECONDS,
        )
        _redis_loop = loop
    return _redis


def _redis_failed(exc: Exception) -> None:
    global _redis_down_until
    _redis_down_until = time.monotonic() + REDIS_RETRY_SECONDS
    # The type only: the message can contain the URL and its password.
    logger.warning("Redis unavailable (%s); using the in-process cache only", type(exc).__name__)


async def cache_get(key: str) -> Optional[Any]:
    """The JSON value stored in Redis, or None. Never raises."""
    try:
        client = _redis_client()
        raw = await client.get(REDIS_NAMESPACE + key) if client is not None else None
        return None if raw is None else json.loads(raw)
    except Exception as exc:  # noqa: BLE001 - a cache fault must not fail a request
        _redis_failed(exc)
        return None


async def cache_set(key: str, value: Any, ttl: float) -> None:
    """Store a value in Redis as JSON for `ttl` seconds. Never raises."""
    from fastapi.encoders import jsonable_encoder

    try:
        client = _redis_client()
        if client is not None:
            await client.set(REDIS_NAMESPACE + key, json.dumps(jsonable_encoder(value)), ex=max(1, int(ttl)))
    except Exception as exc:  # noqa: BLE001
        _redis_failed(exc)


async def cache_delete(pattern: str) -> None:
    """Delete a key, or every key matching a glob such as "obs:*". Never raises."""
    try:
        client = _redis_client()
        if client is None:
            return
        if "*" not in pattern:
            await client.delete(REDIS_NAMESPACE + pattern)
            return
        keys = [k async for k in client.scan_iter(match=REDIS_NAMESPACE + pattern, count=500)]
        if keys:
            await client.delete(*keys)
    except Exception as exc:  # noqa: BLE001
        _redis_failed(exc)


async def invalidate(prefix: str) -> None:
    """Drop a family of keys from this process and from Redis."""
    cache.invalidate_prefix(prefix)
    await cache_delete(prefix + "*")


async def invalidate_after_ingestion() -> None:
    """New observations, scores or alerts: drop every answer derived from them.
    Boundaries stay (see invalidate_observation_caches)."""
    await invalidate(OBSERVATION_PREFIX)
    await invalidate(OFFICER_PREFIX)


async def _load_shared(key: str) -> None:
    """Copy Redis' answer, if any, into process memory with its remaining life."""
    entry = await cache_get(key)
    if not isinstance(entry, dict) or "fresh_until" not in entry:
        return
    now = time.time()
    fresh_for = entry["fresh_until"] - now
    cache.set(key, entry["value"], fresh_for, stale_for=entry["stale_until"] - entry["fresh_until"])


async def _store(key: str, value: Any, ttl: float, stale_for: float) -> None:
    cache.set(key, value, ttl, stale_for=stale_for)
    fresh_until = time.time() + ttl
    await cache_set(key, {"value": value, "fresh_until": fresh_until, "stale_until": fresh_until + stale_for},
                    ttl + stale_for)


async def cached_value(key: str, ttl: float, compute: Callable[[], Awaitable[T]]) -> T:
    """The answer under `key`, from memory, then Redis, then `compute`. Never
    stale. For answers that depend on the caller: put the caller in the key."""
    hit = cache.get(key)
    if hit is not None:
        return hit
    async with cache._locks.setdefault(key, asyncio.Lock()):
        hit = cache.get(key)
        if hit is None:
            await _load_shared(key)
            hit = cache.get(key)
        if hit is None:
            hit = await compute()
            await _store(key, hit, ttl, 0.0)
        return hit


def invalidate_observation_caches() -> None:
    """Call after an ingestion run so the dashboard reflects new data.

    Boundaries are intentionally left alone: an ingestion run does not change
    them, and re-exporting them from Earth Engine is the one genuinely
    expensive thing this cache prevents.
    """
    cache.invalidate_prefix(OBSERVATION_PREFIX)


# Parameters that identify the caller or the connection, not the answer.
_NOT_PART_OF_THE_ANSWER = frozenset({"db", "_user", "user", "_admin", "request", "response"})


# How long an expired answer may still be served while it is recomputed in
# the background. Observation data changes daily, so an answer a few minutes
# past its TTL is still today's answer; what the user must never see again is
# a 5-25 s cold computation on an ordinary page load.
STALE_FOR = 86_400.0

_refreshing: set[str] = set()


def cached_response(name: str, ttl: float = OVERVIEW_TTL, prefix: str = OBSERVATION_PREFIX,
                    stale_for: float = STALE_FOR):
    """Cache a read-only GET endpoint's JSON for `ttl` seconds.

    Keyed on every query parameter, so different filters never share an
    answer. Authentication is NOT cached: the user dependency is still
    resolved on every request before this runs, only the computed payload is
    reused. Only for endpoints whose answer is the same for every caller who
    may see it.

    Stale-while-revalidate: once `ttl` has passed, the previous answer is
    still returned at once and a fresh one is computed in the background on
    its own database session (the request's session closes with the request).
    Pass stale_for=0 where an answer past its TTL must not be shown (alerts).

    functools.wraps keeps the original signature visible to FastAPI (it reads
    it through __wrapped__), so query parameters and dependencies are
    unchanged.
    """

    def decorate(endpoint):
        @functools.wraps(endpoint)
        async def wrapper(**kwargs):
            key = f"{prefix}{name}:" + "|".join(
                f"{k}={kwargs[k]!r}" for k in sorted(kwargs) if k not in _NOT_PART_OF_THE_ANSWER
            )
            fresh = cache.get(key)
            if fresh is not None:
                return fresh
            stale = cache.get_stale(key)
            if stale is None:
                await _load_shared(key)
                fresh = cache.get(key)
                if fresh is not None:
                    return fresh
                stale = cache.get_stale(key)
            if stale is not None and "db" in kwargs:
                if key not in _refreshing:
                    _refreshing.add(key)
                    asyncio.create_task(_refresh(endpoint, kwargs, key, ttl, stale_for))
                return stale

            async def compute():
                return await endpoint(**kwargs)

            lock = cache._locks.setdefault(key, asyncio.Lock())
            async with lock:
                hit = cache.get(key)
                if hit is not None:
                    return hit
                value = await compute()
                await _store(key, value, ttl, stale_for)
                return value

        return wrapper

    return decorate


async def _refresh(endpoint, kwargs: dict, key: str, ttl: float, stale_for: float) -> None:
    """Recompute one cached answer on a session of its own. Never raises: on
    failure the stale answer stays and the next request tries again."""
    from app.db.database import AsyncSessionLocal

    try:
        async with AsyncSessionLocal() as session:
            value = await endpoint(**{**kwargs, "db": session})
        await _store(key, value, ttl, stale_for)
    except Exception:  # noqa: BLE001 - background work must not crash the loop
        logger.exception("background refresh failed for %s", key)
    finally:
        _refreshing.discard(key)
