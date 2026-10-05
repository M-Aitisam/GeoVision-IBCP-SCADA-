# packages/backend/scripts/test_drought.py
"""Module 9.2 — end-to-end check against the REAL database.

    cd packages/backend
    python scripts/test_drought.py [--date YYYY-MM-DD]

1. Picks 5 real districts from gv_region_geometry_stats: the first region id
   in each of the five most populous provinces, so the sample spans the
   country rather than one cluster. Nothing is hardcoded.
2. Runs the drought computation twice for the same week, the second run to
   prove re-running updates in place instead of duplicating.
3. Reads the 5 districts' stored rows back and prints them. A district with no
   score is printed with the job's real skip reason, never a placeholder.
4. Verifies: score in 0–100, valid severity label, score_date present, the row
   actually exists in drought_scores, at most one row per (region, date), and
   the table's constraints exist in the live schema.

Exit codes: 0 = every check passed on 5 scored districts; 1 = a check failed;
2 = the checks that could run passed, but fewer than 5 of the sampled
districts could be scored (e.g. missing rainfall history), so the score
checks were not fully exercised. That case is reported, not hidden.
"""
from __future__ import annotations

import argparse
import asyncio
import sys
from datetime import date
from pathlib import Path

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from sqlalchemy import func, select, text  # noqa: E402

from app.databases.timestampdb.events import RegionGeometryStats  # noqa: E402
from app.db.database import AsyncSessionLocal  # noqa: E402
from app.db.models import DroughtScore  # noqa: E402
from app.services.features.drought_job import (  # noqa: E402
    _Skip,
    evaluate_regions,
    run_drought_computation,
)
from app.services.features.drought_service import SEVERITIES  # noqa: E402

SAMPLE_SIZE = 5


class Checks:
    def __init__(self) -> None:
        self.failed = 0

    def check(self, ok: bool, label: str) -> None:
        print(f"  [{'PASS' if ok else 'FAIL'}] {label}")
        if not ok:
            self.failed += 1


async def _sample_regions(db) -> list[RegionGeometryStats]:
    by_province = (
        await db.execute(
            select(RegionGeometryStats.province, func.count())
            .group_by(RegionGeometryStats.province)
            .order_by(func.count().desc(), RegionGeometryStats.province)
        )
    ).all()
    picks: list[RegionGeometryStats] = []
    for province, _ in by_province:
        region = await db.scalar(
            select(RegionGeometryStats)
            .where(RegionGeometryStats.province == province)
            .order_by(RegionGeometryStats.region_id)
            .limit(1)
        )
        if region is not None:
            picks.append(region)
        if len(picks) == SAMPLE_SIZE:
            break
    return picks


def _table(rows: list[tuple[str, ...]]) -> str:
    headers = ("Region ID", "District", "Province", "Score", "Severity", "Score Date")
    widths = [max(len(h), *(len(r[i]) for r in rows)) for i, h in enumerate(headers)]
    rule = "+" + "+".join("-" * (w + 2) for w in widths) + "+"
    line = lambda cells: "| " + " | ".join(c.ljust(w) for c, w in zip(cells, widths)) + " |"  # noqa: E731
    return "\n".join([rule, line(headers), rule, *(line(r) for r in rows), rule])


async def main(target: date | None) -> int:
    checks = Checks()

    print("Schema")
    async with AsyncSessionLocal() as db:
        constraints = {
            name
            for (name,) in (
                await db.execute(
                    text(
                        "select constraint_name from information_schema.table_constraints "
                        "where table_name = 'drought_scores'"
                    )
                )
            ).all()
        }
        version = await db.scalar(text("select version_num from alembic_version"))
    checks.check(bool(constraints), "drought_scores table exists")
    checks.check("uq_drought_region_score_date" in constraints, "unique (region_id, score_date)")
    checks.check("fk_drought_scores_region_id" in constraints, "foreign key to gv_region_geometry_stats")
    checks.check(version == "0008_drought_scores", f"alembic head is 0008_drought_scores (found {version})")
    if not constraints:
        print("\nRun `alembic upgrade head` first.")
        return 1

    async with AsyncSessionLocal() as db:
        sample = await _sample_regions(db)
    if len(sample) < SAMPLE_SIZE:
        print(f"only {len(sample)} region(s) in gv_region_geometry_stats")
        return 1
    ids = [r.region_id for r in sample]

    print("\nComputation (all districts), run twice for the same week")
    first = await run_drought_computation(target)
    second = await run_drought_computation(
        date.fromisoformat(first["score_date"]) if first["score_date"] else target
    )
    score_date = date.fromisoformat(first["score_date"]) if first["score_date"] else None
    print(f"  score_date: {first['score_date']}")
    print(f"  processed: {first['regions_processed']} / {first['regions_considered']}")
    print(f"  skipped:   {first['skipped_reasons']}")
    print(f"  severity:  {first['severity_counts']}")
    checks.check(score_date is not None, "a score date was determined")
    checks.check(
        first["regions_processed"] == second["regions_processed"],
        "second run processed the same districts",
    )
    if score_date is None:
        return 1

    async with AsyncSessionLocal() as db:
        stored_rows = (
            await db.execute(
                select(DroughtScore).where(
                    DroughtScore.region_id.in_(ids), DroughtScore.score_date == score_date
                )
            )
        ).scalars().all()
        stored = {r.region_id: r for r in stored_rows}
        on_date = await db.scalar(
            select(func.count()).select_from(DroughtScore).where(DroughtScore.score_date == score_date)
        )
        duplicates = await db.scalar(
            text(
                "select count(*) from (select region_id, score_date from drought_scores "
                "group by 1, 2 having count(*) > 1) d"
            )
        )
        outcomes = await evaluate_regions(db, score_date, ids)

    print(f"\n{SAMPLE_SIZE} sampled districts at {score_date}")
    table_rows: list[tuple[str, ...]] = []
    for region in sample:
        row = stored.get(region.region_id)
        if row is not None:
            table_rows.append(
                (region.region_id, region.district or "", region.province or "",
                 str(row.drought_score), row.severity, row.score_date.isoformat())
            )
        else:
            outcome = outcomes.get(region.region_id)
            why = outcome.detail if isinstance(outcome, _Skip) else "no row stored"
            table_rows.append(
                (region.region_id, region.district or "", region.province or "",
                 "-", f"skipped: {why}", score_date.isoformat())
            )
    print(_table(table_rows))

    print("\nChecks")
    checks.check(on_date == first["regions_processed"], f"rows stored at {score_date} == districts processed ({on_date})")
    checks.check(duplicates == 0, "no duplicate (region_id, score_date) rows after two runs")
    for region_id, row in stored.items():
        checks.check(0 <= row.drought_score <= 100, f"{region_id}: score {row.drought_score} within 0-100")
        checks.check(row.severity in SEVERITIES, f"{region_id}: severity {row.severity!r} is a valid tier")
        checks.check(row.score_date is not None, f"{region_id}: score_date present")
        expected = outcomes.get(region_id)
        if not isinstance(expected, _Skip) and expected is not None:
            checks.check(
                expected["drought_score"] == row.drought_score,
                f"{region_id}: stored score matches a fresh recomputation",
            )

    if checks.failed:
        print(f"\nFAILED: {checks.failed} check(s)")
        return 1
    if len(stored) < SAMPLE_SIZE:
        print(
            f"\nINCOMPLETE: {len(stored)} of {SAMPLE_SIZE} sampled districts have a score. "
            "The skip reasons above come from the real data, not from an error."
        )
        return 2
    print(f"\nOK: all checks passed on {SAMPLE_SIZE} real districts")
    return 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--date", type=date.fromisoformat, help="score date (YYYY-MM-DD)")
    args = parser.parse_args()
    sys.exit(asyncio.run(main(args.date)))
