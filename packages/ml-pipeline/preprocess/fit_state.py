# packages/ml-pipeline/preprocess/fit_state.py
"""Every statistic the feature pipeline fits on training years, saved once.

Why this exists. A forecast feature row needs statistics fitted on the
training years (2016-2022): clip bounds, the SPI-3 gamma parameters per
district and month, the LST monthly climatology, and the seasonal drought-
score and rainfall climatologies. Fitting them at serving time meant the
daily forecast had to load the 2016-2023 observation history, which lives in
a CSV export on one laptop (the database keeps 2024 onward only), so the
scheduled job could not run anywhere else.

The statistics are fixed once a model is trained, so they are fitted once,
at export time, and stored in the model artifact (`fit_state`). Serving then
needs only recent observations: enough for the trailing windows (90-day SPI
total, 30-day rolling means, 14-day lags) and the 365-day LST drift. With
the state supplied, every feature on every row at least
`WARMUP_DAYS` after the first observation is identical to the one built from
the full history (tests/test_fit_state.py checks this).
"""
from __future__ import annotations

import hashlib
import json
from dataclasses import asdict
from datetime import date
from typing import Any

import pandas as pd

from preprocess import clean, features, horizon, pivot, target
from preprocess.config import METRICS, PipelineConfig

FORMAT = "fit-state-v1"

#: Days of recent observations serving needs before features are exact: the
#: LST drift's trailing year (LST_DRIFT_WINDOW_DAYS), plus the 29 days before
#: a row that the drift-corrected 30-day rolling LST reads the drift on
#: (features.DRIFT_CORRECTED_LST), plus the longest a composite is carried
#: forward and re-dated (16-day MOD13Q1 + 15 days to availability), because
#: the first days of a window have nothing older to carry forward. SPI-3
#: needs 90 and the rolling means 30, both inside this.
WARMUP_DAYS = features.LST_DRIFT_WINDOW_DAYS + max(features.ROLLING_WINDOWS + features.LAGS) - 1 + max(
    spec.ffill_days + spec.available_after_days for spec in METRICS.values()
)


class FitStateError(ValueError):
    """A fit state that cannot be used with this configuration."""


def fit(observations: pd.DataFrame, config: PipelineConfig) -> dict[str, Any]:
    """Fit every training-period statistic from the full observation history."""
    if config.use_vci_for_ndvi:
        # VCI bounds are a further fitted table; no deployed model uses VCI.
        raise FitStateError("fit state does not support use_vci_for_ndvi=True")
    wide = pivot.to_wide(observations)
    bounds = clean.fit_clip_bounds(wide, config.fit_end, config.clip_quantiles)
    daily = clean.forward_fill(clean.reindex_daily(clean.apply_clip(wide, bounds)))
    frame = features.build_features(
        daily, spi_window_days=config.spi_window_days, fit_end=config.fit_end,
        spi_fit_end=config.spi_fit_end, lst_drift_window_days=config.lst_drift_window_days,
    )
    spi_params = features.fit_spi_params(frame, config.spi_window_days, config.spi_fit_end or config.fit_end)
    lst_clim = features.fit_lst_climatology(frame, config.fit_end)
    frame = target.add_target(frame, config.horizon_days, use_vci=False, fit_end=config.fit_end)
    tables = horizon.fit_climatology_tables(frame, config.fit_end)

    state = {
        "format": FORMAT,
        "config": _config_json(config),
        "clip_bounds": {k: [float(lo), float(hi)] for k, (lo, hi) in bounds.items()},
        "spi": spi_params,
        "lst_climatology": lst_clim,
        "climatology": tables,
        "history": {
            "first_observation": str(observations["observation_date"].min())[:10],
            "last_observation": str(observations["observation_date"].max())[:10],
            "regions": int(observations["region_id"].nunique()),
        },
        "warmup_days": WARMUP_DAYS,
    }
    state["checksum"] = checksum(state)
    return state


def checksum(state: dict[str, Any]) -> str:
    body = {k: v for k, v in state.items() if k != "checksum"}
    return hashlib.sha256(json.dumps(body, sort_keys=True, default=str).encode()).hexdigest()[:16]


def validate(state: dict[str, Any], config: PipelineConfig) -> None:
    """Refuse a state that is corrupt or was fitted under different settings."""
    if not isinstance(state, dict) or state.get("format") != FORMAT:
        raise FitStateError(f"unsupported fit state format {state.get('format') if isinstance(state, dict) else None!r}")
    if state.get("checksum") != checksum(state):
        raise FitStateError("fit state checksum mismatch (artifact corrupted or edited)")
    saved = state["config"]
    current = _config_json(config)
    keys = ("train_end", "spi_window_days", "spi_fit_end", "lst_drift_window_days", "clip_quantiles")
    diff = {k: (saved.get(k), current.get(k)) for k in keys if saved.get(k) != current.get(k)}
    if diff:
        raise FitStateError(f"fit state was fitted with different settings: {diff}")


def _config_json(config: PipelineConfig) -> dict[str, Any]:
    out = {}
    for k, v in asdict(config).items():
        if k in ("input_path", "output_dir"):
            continue
        out[k] = v.isoformat() if isinstance(v, date) else (list(v) if isinstance(v, tuple) else v)
    return out


def config_from_state(state: dict[str, Any], base: PipelineConfig | None = None) -> PipelineConfig:
    """The PipelineConfig a fit state was fitted with (paths from `base`)."""
    from dataclasses import replace

    c = state["config"]
    as_date = lambda v: date.fromisoformat(v) if v else None  # noqa: E731
    return replace(
        base or PipelineConfig(),
        train_end=as_date(c["train_end"]),
        val_end=as_date(c["val_end"]),
        horizon_days=int(c["horizon_days"]),
        clip_quantiles=tuple(c["clip_quantiles"]),
        spi_window_days=int(c["spi_window_days"]),
        use_vci_for_ndvi=bool(c.get("use_vci_for_ndvi", False)),
        loyo_climatology=bool(c.get("loyo_climatology", True)),
        spi_fit_end=as_date(c.get("spi_fit_end")),
        lst_drift_window_days=int(c.get("lst_drift_window_days", 0)),
    )
