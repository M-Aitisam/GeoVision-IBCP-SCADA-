# packages/backend/app/services/ml/forecast_model.py
"""Loads the exported drought forecast model (CatBoost) once per process.

The artifact is ~1.7 MB of JSON and loads in well under a second. It is
loaded lazily on first use and cached, and app startup warms the cache so the
first request does not pay for it (on Vercel, startup may not run; then the
first request loads it). A missing or broken artifact raises
ForecastModelUnavailable, which the endpoints turn into a clear 503, never a
made-up prediction.
"""
from __future__ import annotations

import logging
import time
from functools import lru_cache
from pathlib import Path

from app.core.config import settings
from app.services.ml.catboost_runtime import CatBoostRuntime

logger = logging.getLogger(__name__)

ARTIFACT_DIR = Path(__file__).resolve().parent / "artifacts"
TARGET = "drought_class_14d"


class ForecastModelUnavailable(RuntimeError):
    pass


@lru_cache(maxsize=4)
def _load(path_str: str) -> CatBoostRuntime:
    started = time.perf_counter()
    runtime = CatBoostRuntime.from_file(Path(path_str))
    logger.info("loaded forecast model %s (%d trees) in %.0f ms", runtime.model_version,
                len(runtime.trees), (time.perf_counter() - started) * 1000)
    return runtime


def get_forecast_model() -> CatBoostRuntime:
    if not settings.ML_FORECAST_ENABLED:
        raise ForecastModelUnavailable("ML forecasts are disabled (ML_FORECAST_ENABLED=false)")
    path = ARTIFACT_DIR / f"{settings.ML_FORECAST_ARTIFACT}.json"
    if not path.exists():
        raise ForecastModelUnavailable(
            f"no model artifact at {path.name}; run `python -m serving.export_model` in packages/ml-pipeline")
    try:
        return _load(str(path))
    except Exception as exc:  # noqa: BLE001
        logger.exception("failed to load forecast model %s", path)
        # Exception type only: the message can carry a server path, and it reaches the browser.
        raise ForecastModelUnavailable(f"model artifact {path.name} failed to load ({type(exc).__name__})") from exc


def warm_up() -> None:
    """Called at app startup. Never raises: a missing model must not stop the API."""
    try:
        get_forecast_model()
    except ForecastModelUnavailable as exc:
        logger.warning("forecast model not loaded at startup: %s", exc)
