# packages/backend/app/main.py
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from slowapi import _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded

from app.api.v1.api import api_router
from app.core.config import settings
from app.core.deps import limiter

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)-7s %(name)s | %(message)s",
)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    """Load the drought forecast model once at startup, so the first request
    does not pay for it. Never raises: the API must start even without a model
    artifact (the forecast endpoints then answer 503)."""
    import asyncio

    from app.db.database import warm_pool
    from app.services.ml.forecast_model import warm_up

    warm_up()
    # In the background, so the server accepts requests at once; the first
    # page load then finds connections already open instead of opening each
    # one to the remote database itself (2-5 s apiece).
    async def _warm() -> None:
        from app.services.cache_warmer import warm_default_views

        if await warm_pool():
            await warm_default_views()

    warming = asyncio.create_task(_warm())

    # Photo storage: make sure the private bucket exists, and say plainly in
    # the log when it is not configured (photos then answer 503).
    async def _photo_bucket() -> None:
        from app.core.config import settings
        from app.services import field_photos

        log = logging.getLogger("app.photos")
        if not settings.photo_storage_configured:
            log.warning("field report photos DISABLED: set SUPABASE_SERVICE_ROLE_KEY "
                        "(and SUPABASE_URL if not using a Supabase DATABASE_URL)")
            return
        try:
            log.info("field photo bucket '%s': %s", settings.FIELD_PHOTO_BUCKET, await field_photos.ensure_bucket())
        except field_photos.PhotoStorageUnavailable as exc:
            log.error("field photo storage check failed: %s", exc)

    photo_check = asyncio.create_task(_photo_bucket())
    yield
    if not photo_check.done():
        photo_check.cancel()
    if not warming.done():
        warming.cancel()
    # Hand the connections back to Supabase now. Its session pooler allows 14
    # clients, and connections left open by a stopped process (every --reload
    # restart) would otherwise count against that until they time out.
    from app.db.database import engine

    await engine.dispose()


app = FastAPI(
    lifespan=lifespan,
    title="IBCP-SCADA API",
    description="Indus Basin Cyber-Physical SCADA System",
    version="1.0.0",
    # Interactive docs are useful in development but expose the full API
    # surface; disabled in production unless explicitly re-enabled.
    docs_url="/docs" if settings.ENABLE_DOCS else None,
    redoc_url="/redoc" if settings.ENABLE_DOCS else None,
    openapi_url="/openapi.json" if settings.ENABLE_DOCS else None,
)

# Brute-force throttle. The limits themselves are declared per endpoint in
# app/api/v1/endpoints/auth.py; this just registers the limiter and the 429.
app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    # Wildcards in allow_origins are matched as literal strings by Starlette,
    # so "https://*.vercel.app" silently matched nothing. Preview deployments
    # need a regex. Outside production any localhost port is also accepted.
    allow_origin_regex=settings.cors_origin_regex,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type"],
)


@app.get("/")
async def root():
    return {
        "message": "IBCP-SCADA API",
        "version": "1.0.0",
        "status": "operational",
    }


@app.get("/health")
async def health_check():
    return {"status": "healthy"}


app.include_router(api_router, prefix="/api/v1")


if __name__ == "__main__":
    # Local development only. Vercel imports `app` directly via index.py.
    import uvicorn

    uvicorn.run("app.main:app", host="127.0.0.1", port=8000, reload=True)
