# packages/backend/app/services/system_health.py
"""Live health checks for the administrator overview.

Each check is measured now, against the real database: nothing is cached,
assumed or filled in. The dataset checks reuse geovision_service's
dataset_catalog, so the "N of 5 healthy" figure on the overview and the
per-check list shown to administrators can never disagree.

Errors are reported by type and a short message only; connection strings,
hosts and credentials never leave this module.
"""
from __future__ import annotations

import time
from datetime import date, datetime, timezone
from typing import Any, Optional

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.services import geovision_service as gv

# Tables the overview and the ingestion pipeline cannot work without.
REQUIRED_TABLES: tuple[str, ...] = (
    "users",
    "gee_satellite_observations",
    "gee_ingestion_runs",
    "gee_ingestion_checkpoints",
    "gee_ingestion_locks",
)


def _error(exc: BaseException) -> str:
    # The first line of the message is enough to act on; driver messages can
    # run on with the SQL and parameters, which have no place in a response.
    first = str(exc).strip().splitlines()[0] if str(exc).strip() else ""
    return f"{type(exc).__name__}: {first[:200]}" if first else type(exc).__name__


async def database_check(db: AsyncSession) -> dict[str, Any]:
    """Can we reach the database, and are the required tables there?"""
    started = time.perf_counter()
    try:
        await db.execute(text("SELECT 1"))
    except Exception as exc:  # noqa: BLE001 - reported, not raised
        return {
            "status": "FAILED",
            "detail": f"Database did not answer: {_error(exc)}",
            "latency_ms": None,
            "missing_tables": None,
        }
    latency_ms = round((time.perf_counter() - started) * 1000, 1)

    try:
        missing = []
        for table in REQUIRED_TABLES:
            found = (
                await db.execute(text("SELECT to_regclass(:name)"), {"name": f"public.{table}"})
            ).scalar()
            if found is None:
                missing.append(table)
    except Exception as exc:  # noqa: BLE001
        return {
            "status": "FAILED",
            "detail": f"Connected, but the table check failed: {_error(exc)}",
            "latency_ms": latency_ms,
            "missing_tables": None,
        }

    if missing:
        return {
            "status": "FAILED",
            "detail": f"Connected, but required tables are missing: {', '.join(missing)}",
            "latency_ms": latency_ms,
            "missing_tables": missing,
        }
    return {
        "status": "HEALTHY",
        "detail": f"Connected; all {len(REQUIRED_TABLES)} required tables present",
        "latency_ms": latency_ms,
        "missing_tables": [],
    }


async def health_checks(db: AsyncSession, today: Optional[date] = None) -> dict[str, Any]:
    """The database check plus one check per dataset, with when they ran."""
    checked_at = datetime.now(timezone.utc)
    database = await database_check(db)

    checks: Optional[list[dict[str, Any]]] = None
    datasets_error: Optional[str] = None
    # Connected is enough to try: a missing table makes the catalogue fail,
    # and that failure is reported below rather than hidden.
    if database["latency_ms"] is not None:
        try:
            catalog = await gv.dataset_catalog(db, today=today)
            checks = [
                {
                    "dataset": d["dataset"],
                    "state": d["health"]["state"],
                    "detail": d["health"]["detail"],
                    "cause": d["health"].get("cause"),
                    "age_days": d["health"]["age_days"],
                    "staleness_threshold_days": d["health"]["staleness_threshold_days"],
                    "latest_observation": d["coverage"]["latest_observation"],
                    "latest_available_at_source": d["latest_available_at_source"],
                    "last_run_at": d["last_run_at"],
                    "last_status": d["last_status"],
                }
                for d in catalog
            ]
        except Exception as exc:  # noqa: BLE001
            datasets_error = f"Dataset checks could not run: {_error(exc)}"
    else:
        datasets_error = "Dataset checks skipped: the database could not be reached"

    return {
        "checked_at": checked_at.isoformat(),
        "database": database,
        "datasets": {
            "total": len(checks) if checks is not None else None,
            "healthy": sum(1 for c in checks if c["state"] == "HEALTHY") if checks is not None else None,
            "checks": checks,
            "error": datasets_error,
        },
    }
