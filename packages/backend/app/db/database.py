# packages/backend/app/db/database.py
import os
import time

from sqlalchemy import event, exc
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import declarative_base
from sqlalchemy.pool import NullPool

from app.core.config import settings

# Connection pooling and serverless do not mix.
#
# An asyncpg connection is bound to the event loop that opened it. The engine
# is module-level, so it survives across invocations of a warm serverless
# function — but the event loop does not. A pooled connection handed to a new
# loop fails with "attached to a different loop" or "'NoneType' has no
# attribute 'send'".
#
# NullPool opens a connection per session and closes it afterwards, which is
# the correct trade-off for serverless and for short-lived CLI runs.
#
# It is the WRONG trade-off for a long-lived server, and expensively so. Against
# a managed Postgres in another region, opening a connection (TCP + TLS + auth)
# measured ~3.2s from here, while a query on an already-open connection costs
# ~0.2s. With NullPool every request paid that 3.2s again; pooling cut endpoint
# latency from ~3.5s to ~1.2s.
#
# So the default is now chosen from the runtime rather than assumed:
#   - serverless (Vercel sets VERCEL=1)  -> NullPool, because a pooled
#     asyncpg connection is bound to the event loop that opened it and a warm
#     function invocation gets a new loop, which fails with
#     "attached to a different loop".
#   - anything else (uvicorn, container, VM) -> pooled.
# DB_POOL_ENABLED still overrides explicitly in both directions.
#
# Set it to false for any harness that runs each request in a FRESH event loop
# — notably fastapi.testclient.TestClient, which drives the app through a
# per-request portal. A pooled connection handed to the next request's loop
# fails with "Event loop is closed". Under uvicorn this cannot happen: the
# whole process shares one loop.
_IS_SERVERLESS = bool(os.getenv("VERCEL") or os.getenv("AWS_LAMBDA_FUNCTION_NAME"))
_POOL_OVERRIDE = os.getenv("DB_POOL_ENABLED", "").strip().lower()

if _POOL_OVERRIDE in {"1", "true", "yes"}:
    _POOLING_ENABLED = True
elif _POOL_OVERRIDE in {"0", "false", "no"}:
    _POOLING_ENABLED = False
else:
    _POOLING_ENABLED = not _IS_SERVERLESS

def _env_int(name: str, default: int) -> int:
    try:
        return max(0, int(os.getenv(name, "")))
    except ValueError:
        return default


# Pool sizing. The database is a remote Supabase pooler (one round trip is
# ~230 ms from here, and opening a connection — TCP, TLS, auth — takes 2-5 s).
# A dashboard page fires 10+ requests at once; with pool_size=5 every request
# past the fifth opened a NEW connection and, being overflow, closed it again
# on return, so a simple /auth/me took up to 6 s under a page load.
#
# Now: a fixed set of connections, opened at startup (warm_pool) and never
# churned. A request beyond them waits for one to come back (a fraction of a
# second) instead of opening its own. 8 because Supabase's session pooler
# allows 14 clients in total, shared with migrations, scripts and the
# connections a killed --reload worker leaves behind until they time out.
POOL_SIZE = _env_int("DB_POOL_SIZE", 8)
MAX_OVERFLOW = _env_int("DB_MAX_OVERFLOW", 0)

_engine_kwargs: dict = {"echo": False}
if _POOLING_ENABLED:
    _engine_kwargs.update(pool_size=POOL_SIZE, max_overflow=MAX_OVERFLOW)
else:
    _engine_kwargs.update(poolclass=NullPool)

engine = create_async_engine(settings.DATABASE_URL, **_engine_kwargs)

# Ping only connections that have sat idle, instead of pool_pre_ping's ping on
# every checkout. Under asyncpg a ping is BEGIN, ";" and ROLLBACK — three round
# trips, measured at 540-720 ms against the Tokyo-region Supabase from here,
# which was more than the query it guarded (~360 ms). A connection returned
# moments ago cannot have been dropped by the server in between; one that has
# been idle longer than this might have been, so it is still checked.
_PING_IF_IDLE_SECONDS = 30.0

if _POOLING_ENABLED:

    @event.listens_for(engine.sync_engine, "checkin")
    def _stamp_checkin(_dbapi_connection, connection_record) -> None:
        connection_record.info["checked_in_at"] = time.monotonic()

    @event.listens_for(engine.sync_engine, "checkout")
    def _ping_if_idle(dbapi_connection, connection_record, _connection_proxy) -> None:
        # A connection opened just now has no stamp and needs no ping.
        checked_in_at = connection_record.info.get("checked_in_at")
        if checked_in_at is None or time.monotonic() - checked_in_at < _PING_IF_IDLE_SECONDS:
            return
        try:
            engine.dialect.do_ping(dbapi_connection)
        except Exception:
            # The pool discards this connection and checks out a fresh one,
            # exactly what pool_pre_ping does on a failed ping.
            raise exc.DisconnectionError() from None

AsyncSessionLocal = async_sessionmaker(
    bind=engine, expire_on_commit=False, class_=AsyncSession
)

Base = declarative_base()


async def get_db():
    """FastAPI dependency yielding a session, rolled back on error.

    Without the explicit rollback a failed request could return its connection
    to the caller mid-transaction; with NullPool the connection is closed on
    exit either way, but the rollback keeps behaviour identical under pooling.
    """
    async with AsyncSessionLocal() as session:
        try:
            yield session
        except Exception:
            await session.rollback()
            raise


async def warm_pool(connections: int | None = None, timeout: float = 30.0) -> int:
    """Open the pool's connections now, concurrently, instead of on the first
    page load. Returns how many opened. Never raises: the API must start even
    when the database is unreachable (requests then fail with their own error).
    """
    if not _POOLING_ENABLED:
        return 0
    import asyncio
    import logging

    from sqlalchemy import text

    wanted = POOL_SIZE if connections is None else connections
    opened = 0

    async def _open() -> None:
        nonlocal opened
        # Returned to the pool the moment it is ready, so a request arriving
        # during warm-up never waits for the slowest connection to open.
        async with engine.connect() as conn:
            await conn.execute(text("select 1"))
        opened += 1

    try:
        await asyncio.wait_for(
            asyncio.gather(*(_open() for _ in range(wanted)), return_exceptions=True),
            timeout,
        )
    except Exception:  # timeout or cancellation: keep whatever opened
        pass
    logging.getLogger(__name__).info("database pool warmed: %d/%d connections", opened, wanted)
    return opened
