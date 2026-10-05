from datetime import date

import pytest

from app.ingestion.backfill import BACKFILL_CHUNK_DAYS, planned_rows


def test_plan_is_bounded_and_inclusive():
    rows = planned_rows(date(2024, 1, 1), date(2024, 2, 15), ["mod11a2"])
    assert rows[0]["chunk_start"] == date(2024, 1, 1)
    assert rows[-1]["chunk_end"] == date(2024, 2, 15)
    assert all(
        (row["chunk_end"] - row["chunk_start"]).days + 1
        <= BACKFILL_CHUNK_DAYS["mod11a2"]
        for row in rows
    )


def test_default_plan_covers_the_backfill_datasets_without_sentinel2():
    """Sentinel-2 is deliberately excluded (see BACKFILL_DATASETS): its
    history was already backfilled, and re-planning it would re-ingest
    hundreds of MB of optical data."""
    rows = planned_rows(date(2024, 1, 1), date(2024, 1, 1))
    assert {row["dataset"] for row in rows} == {
        "chirps", "mod13q1", "mod11a2", "sentinel1"
    }


def test_explicitly_planning_an_excluded_dataset_is_a_clear_error():
    with pytest.raises(ValueError, match="not part of the automated backfill"):
        planned_rows(date(2024, 1, 1), date(2024, 1, 1), ["sentinel2"])


def test_unknown_dataset_is_rejected():
    with pytest.raises(ValueError, match="unknown backfill dataset"):
        planned_rows(date(2024, 1, 1), date(2024, 1, 1), ["landsat9"])