# packages/ml-pipeline/tests/test_history_archive.py
"""The Supabase history archive: canonical form, checksums, coverage, gaps."""
from __future__ import annotations

from types import SimpleNamespace

import pandas as pd
import pytest

pytest.importorskip("pyarrow")

from history import archive  # noqa: E402


def _obs(rows):
    return pd.DataFrame(rows, columns=archive.COLUMNS)


SAMPLE = _obs([
    ("2", "Sindh", "Thatta", "2017-03-02", "rainfall_mm", 1.5),
    ("1", "Punjab", "Lahore", "2016-01-05", "ndvi", 0.31),
    ("1", "Punjab", "Lahore", "2016-01-05", "ndvi", 0.31),   # exact duplicate
    ("1", "Punjab", "Lahore", "2016-01-21", "ndvi", 0.35),
    ("2", "Sindh", "Thatta", "2016-02-01", "rainfall_mm", 0.0),
])


def test_years_are_split_deduplicated_and_described():
    records = archive.year_records(SAMPLE, [2016, 2017, 2018], source="test")
    by_year = {r["year"]: r for r in records}
    assert sorted(by_year) == [2016, 2017]          # no empty 2018 row
    r16 = by_year[2016]
    assert r16["rows"] == 3 and r16["regions"] == 2
    assert str(r16["date_min"]) == "2016-01-05" and str(r16["date_max"]) == "2016-02-01"
    assert r16["coverage"]["ndvi"] == {"rows": 2, "regions": 1, "days": 2,
                                       "first": "2016-01-05", "last": "2016-01-21"}
    assert r16["content_sha256"] == archive.sha256(r16["payload"])


def test_content_hash_is_stable_whatever_the_input_order():
    a = archive.year_records(SAMPLE, [2016], "x")[0]
    b = archive.year_records(SAMPLE.iloc[::-1], [2016], "x")[0]
    assert a["content_sha256"] == b["content_sha256"]


def test_round_trip_keeps_values():
    rec = archive.year_records(SAMPLE, [2016], "x")[0]
    row = SimpleNamespace(year=2016, payload=rec["payload"], content_sha256=rec["content_sha256"], rows=rec["rows"])
    frame = archive.verify_row(row)
    assert sorted(frame["value"].tolist()) == [0.0, 0.31, 0.35]


def test_a_corrupt_file_is_refused():
    rec = archive.year_records(SAMPLE, [2016], "x")[0]
    row = SimpleNamespace(year=2016, payload=rec["payload"][:-3] + b"xyz", content_sha256=rec["content_sha256"],
                          rows=rec["rows"])
    with pytest.raises(archive.ArchiveError, match="checksum"):
        archive.verify_row(row)


def _stored(years):
    rows = []
    for year in years:
        frame = _obs([("1", "P", "D", f"{year}-06-01", "ndvi", 0.2)])
        rec = archive.year_records(frame, [year], "x")[0]
        rows.append(SimpleNamespace(year=year, payload=rec["payload"], content_sha256=rec["content_sha256"],
                                    rows=rec["rows"]))
    return rows


def test_load_history_refuses_a_missing_year(monkeypatch):
    monkeypatch.setattr(archive, "current_rows", lambda *a, **k: _stored([2016, 2018]))
    with pytest.raises(archive.ArchiveError, match=r"missing year\(s\) \[2017\]"):
        archive.load_history(None, "2019-01-01")


def test_load_history_refuses_an_empty_archive(monkeypatch):
    monkeypatch.setattr(archive, "current_rows", lambda *a, **k: [])
    with pytest.raises(archive.ArchiveError, match="holds no history"):
        archive.load_history(None, "2024-01-01")


def test_load_history_returns_loader_columns_before_the_cutoff(monkeypatch):
    monkeypatch.setattr(archive, "current_rows", lambda *a, **k: _stored([2016, 2017]))
    out = archive.load_history(None, "2017-03-01")
    assert list(out.columns) == archive.COLUMNS
    assert out["observation_date"].max() < pd.Timestamp("2017-03-01")
    assert len(out) == 1 and str(out["column"].dtype) == "category"


def test_parse_years():
    assert archive.parse_years("2016-2018,2020") == [2016, 2017, 2018, 2020]
