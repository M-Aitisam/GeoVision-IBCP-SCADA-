# packages/backend/app/services/cache_warmer.py
"""Fill the response cache for the default dashboard views at startup.

Without this the first person to open the dashboard after a restart (every
--reload during development) paid for every heavy aggregate at once: 5-25 s
against the remote database. The views warmed here are the ones a page asks
for with no filter chosen; anything else is computed on first request and then
cached (app.core.cache.cached_response).

The endpoints are called exactly as FastAPI calls them, with every parameter
named, so the cache keys match the ones real requests produce. One view at a
time, on one session each, so warming never takes more than one of the pool's
connections away from real requests.
"""
from __future__ import annotations

import logging
import time

logger = logging.getLogger(__name__)

# The dashboard's own defaults: the API's '3m' and the trends pages' '1y'.
RANGES = ("3m", "1y")


def _views():
    from app.api.v1.endpoints import events, geovision, intelligence
    from app.intelligence import hazards as hazard_engine
    from app.services import geovision_service as gv

    everywhere = gv.RegionFilter(province=None, district=None, tehsil=None, region_id=None)
    for range_key in RANGES:
        window = gv.resolve_window(range_key=range_key, start=None, end=None)
        for endpoint in (geovision.get_overview, geovision.get_regions, geovision.get_satellite_watch):
            yield endpoint, {"window": window, "filters": everywhere}
    yield intelligence.list_hazards, {
        "hazard": hazard_engine.HAZARD_MULTI, "reference_date": None, "province": None,
        "min_score": None, "level": None, "scope": None,
    }
    yield intelligence.hazard_coverage, {}
    yield events.list_hotspots, {"hazard": None, "reference_date": None}


async def warm_default_views() -> int:
    """Compute and cache each default view. Returns how many succeeded.
    Never raises: a view that fails is simply computed on first request."""
    from app.db.database import AsyncSessionLocal

    started = time.monotonic()
    done = 0
    for endpoint, params in _views():
        try:
            async with AsyncSessionLocal() as session:
                await endpoint(**params, db=session, _user=None)
            done += 1
        except Exception:  # noqa: BLE001 - warming must never stop the server
            logger.warning("cache warm-up failed for %s", endpoint.__name__, exc_info=True)
    logger.info("response cache warmed: %d views in %.1f s", done, time.monotonic() - started)
    return done
