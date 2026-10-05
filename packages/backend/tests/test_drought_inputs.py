"""Module 9.2 — minimal drought inputs: planning, checkpoint safety, pruning.

No Earth Engine and no database: the pipeline, store and session are fakes,
and the drought job itself is replaced, so only this module's own decisions
are under test.
"""
from __future__ import annotations

import asyncio
from datetime import date, timedelta
from types import SimpleNamespace

import pytest

from app.services.features import drought_inputs as di
from app.services.features.drought_job import calendar_window, week_ending


# ---------------------------------------------------------------------------
# plan_inputs
# ---------------------------------------------------------------------------


def test_score_dates_are_consecutive_sundays_ending_at_the_latest_week():
    plan = di.plan_inputs(date(2026, 8, 13), weeks=4)
    assert plan.score_dates == [date(2026, 7, 19), date(2026, 7, 26), date(2026, 8, 2), date(2026, 8, 9)]
    assert all(d.weekday() == 6 for d in plan.score_dates)


def test_every_score_date_finds_its_inputs_inside_the_planned_windows():
    plan = di.plan_inputs(date(2026, 8, 13), weeks=4)
    for d in plan.score_dates:
        # The job reads NDVI in [d-32, d] and LST in [d-16, d].
        assert plan.ndvi.start <= d - timedelta(days=di.NDVI_MAX_AGE_DAYS)
        assert plan.lst.start <= d - timedelta(days=di.LST_MAX_AGE_DAYS)
        assert d < plan.ndvi.end and d < plan.lst.end
        # ...and the 30-day rainfall window in every year it uses.
        for window in [*plan.rain_reference, plan.rain_current]:
            s, e = calendar_window(d, (window.end - timedelta(days=1)).year, 30)
            assert window.start <= s and e < window.end


def test_one_reference_window_per_prior_year_back_to_2016():
    plan = di.plan_inputs(date(2026, 8, 13), weeks=4)
    assert [w.start.year for w in plan.rain_reference] == list(range(2016, 2026))
    assert plan.rain_current.start.year == 2026
    assert len(plan.rain_reference) >= 10  # DROUGHT_SPI_MIN_YEARS


def test_trend_across_new_year_keeps_windows_contiguous():
    """The bug this guards: pairing December and January of the same year
    produced an inverted window."""
    plan = di.plan_inputs(date(2026, 1, 5), weeks=4)
    assert plan.score_dates[0].year == 2025 and plan.score_dates[-1].year == 2026
    for w in [*plan.rain_reference, plan.rain_current]:
        assert w.start < w.end
        assert w.days == 30 + 21  # 30-day window + 3 weeks of trend
    # The oldest window would start in Nov 2015, before the archive: dropped.
    assert all(w.start >= date(2016, 1, 1) for w in plan.rain_reference)


def test_default_plan_keeps_well_under_30_mb():
    est = di.plan_inputs(date(2026, 8, 13), weeks=4).estimate()
    assert est["mb_kept"] < 30
    assert est["rows_kept"] < est["rows_peak"]


def test_lst_reference_covers_whole_months_in_every_prior_year():
    plan = di.plan_inputs(date(2026, 8, 13), weeks=4)
    # LST window 3 Jul .. 9 Aug touches July and August.
    assert [(w.start, w.end) for w in plan.lst_reference][:2] == [
        (date(2016, 7, 1), date(2016, 9, 1)),
        (date(2017, 7, 1), date(2017, 9, 1)),
    ]
    assert [w.start.year for w in plan.lst_reference] == list(range(2016, 2026))


def test_lst_reference_handles_december_to_january():
    # Scores 14 Dec .. 4 Jan; LST reaches back 16 days to 28 Nov, so the
    # window touches November, December and January: [1 Nov, 1 Feb) per year.
    plan = di.plan_inputs(date(2026, 1, 5), weeks=4)
    assert plan.lst.start == date(2025, 11, 28)
    for w in plan.lst_reference:
        assert (w.start.month, w.end.month, w.end.year - w.start.year) == (11, 2, 1)


def test_rejects_zero_weeks():
    with pytest.raises(ValueError):
        di.plan_inputs(date(2026, 8, 13), weeks=0)


def test_single_week_is_just_the_current_score():
    plan = di.plan_inputs(date(2026, 8, 13), weeks=1)
    assert plan.score_dates == [week_ending(date(2026, 8, 13))]
    assert plan.rain_current.days == 30


# ---------------------------------------------------------------------------
# refresh_drought_inputs, with fakes
# ---------------------------------------------------------------------------


class _Outcome(SimpleNamespace):
    pass


class FakePipeline:
    def __init__(self, latest: dict[str, date]):
        self.latest = latest
        self.settings = SimpleNamespace(GEE_HISTORICAL_START=date(2016, 1, 1))
        self.runs: list[tuple[str, object]] = []
        self.extractor = SimpleNamespace(latest_available=lambda cfg, ceiling: self.latest.get(cfg.name))

    def prepare(self):
        return None

    async def run(self, mode, dry_run, only, window_override):
        assert mode == "test", "must never run in backfill mode (would move cursors)"
        dataset = only[0]
        self.runs.append((dataset, window_override))
        latest = window_override.end - timedelta(days=1)
        return SimpleNamespace(
            outcomes=[_Outcome(error=None, records_inserted=10, records_updated=0, latest_observation=latest)]
        )


class FakeStore:
    def __init__(self, checkpoints: dict[str, dict]):
        self.checkpoints = {k: dict(v) for k, v in checkpoints.items()}

    async def get_checkpoint(self, name):
        cp = self.checkpoints.get(name)
        return SimpleNamespace(**cp) if cp is not None else None

    async def save_checkpoint(self, name, **fields):
        self.checkpoints.setdefault(name, {}).update(fields)


class FakeSession:
    def __init__(self, preexisting_years: set[int] = frozenset()):
        self.preexisting_years = preexisting_years
        self.deleted_sql: list[str] = []

    async def scalar(self, stmt):
        text = str(stmt.compile(compile_kwargs={"literal_binds": True}))
        return 1 if any(f"'{y}-" in text for y in self.preexisting_years) else 0

    async def execute(self, stmt):
        self.deleted_sql.append(str(stmt.compile(compile_kwargs={"literal_binds": True})))
        return SimpleNamespace(rowcount=123)

    async def commit(self):
        return None


@pytest.fixture
def scored(monkeypatch):
    calls: list = []

    async def fake_rebuild(session, up_to):
        calls.append("baselines")
        return {"computed": 238, "sufficient": 238}

    async def fake_compute(score_date, *, db):
        calls.append(score_date)
        return {
            "score_date": score_date.isoformat(),
            "regions_processed": 119,
            "regions_skipped": 0,
            "skipped_reasons": {},
            "severity_counts": {"Normal": 119},
        }

    monkeypatch.setattr(di, "run_drought_computation", fake_compute)
    monkeypatch.setattr(di, "_rebuild_lst_baselines", fake_rebuild)
    return calls


LATEST = {"mod13q1": date(2026, 8, 13), "mod11a2": date(2026, 8, 13), "chirps": date(2026, 8, 19)}
CHECKPOINTS = {
    name: {"last_successful_observation_date": day, "last_status": "success"}
    for name, day in LATEST.items()
}


def _run(pipeline, store, session, **kw):
    return asyncio.run(di.refresh_drought_inputs(pipeline, store, session, until=date(2026, 10, 4), **kw))


def test_rebuilds_lst_baselines_then_scores_every_week_oldest_first(scored):
    _run(FakePipeline(LATEST), FakeStore(CHECKPOINTS), FakeSession())
    assert scored[0] == "baselines", "the anomaly reference must be rebuilt before scoring"
    weeks = scored[1:]
    assert weeks == sorted(weeks) and len(weeks) == 4
    assert weeks[-1] == date(2026, 8, 9)  # newest week ALL sources reached


def test_fetches_only_the_planned_windows_in_test_mode(scored):
    pipeline = FakePipeline(LATEST)
    _run(pipeline, FakeStore(CHECKPOINTS), FakeSession())
    by_dataset = {}
    for dataset, _ in pipeline.runs:
        by_dataset[dataset] = by_dataset.get(dataset, 0) + 1
    # 10 past-year reference windows + the current one, for rainfall and LST.
    assert by_dataset == {"mod13q1": 1, "mod11a2": 11, "chirps": 11}


def test_daily_watermark_is_not_pulled_back_to_2016(scored):
    store = FakeStore(CHECKPOINTS)
    _run(FakePipeline(LATEST), store, FakeSession())
    for name, original in LATEST.items():
        assert store.checkpoints[name]["last_successful_observation_date"] >= original


def test_prunes_only_windows_that_were_empty_before_the_run(scored):
    session = FakeSession(preexisting_years={2019})
    summary = _run(FakePipeline(LATEST), FakeStore(CHECKPOINTS), session)
    (sql,) = session.deleted_sql
    assert "'2019-" not in sql, "pre-existing archive data must never be pruned"
    assert "'2018-" in sql and "'2020-" in sql
    assert "'2026-" not in sql, "the current-year window is kept"
    assert summary["kept_preexisting_windows"] == 2  # 2019 rainfall + 2019 LST


def test_keep_reference_prunes_nothing(scored):
    session = FakeSession()
    summary = _run(FakePipeline(LATEST), FakeStore(CHECKPOINTS), session, prune=False)
    assert session.deleted_sql == []
    assert summary["pruned_reference_rows"] == 0


def test_dry_run_scores_nothing_and_keeps_checkpoints(scored):
    store = FakeStore(CHECKPOINTS)
    summary = _run(FakePipeline(LATEST), store, FakeSession(), dry_run=True)
    assert scored == [] and summary["scores"] == []  # no rebuild, no scoring
    assert store.checkpoints == CHECKPOINTS


def test_missing_source_fails_before_fetching_anything(scored):
    pipeline = FakePipeline({"mod13q1": date(2026, 8, 13), "mod11a2": date(2026, 8, 13)})
    with pytest.raises(RuntimeError, match="chirps"):
        _run(pipeline, FakeStore(CHECKPOINTS), FakeSession())
    assert pipeline.runs == []
