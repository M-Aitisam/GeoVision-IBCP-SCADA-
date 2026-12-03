"""Module 9.2 — drought score arithmetic, SPI, hysteresis and API gating.

No database and no Earth Engine: the service is pure, the job's per-district
step takes plain inputs, and the API tests override the auth and DB
dependencies.
"""
from __future__ import annotations

import math
from datetime import date, timedelta

import pytest
from fastapi.testclient import TestClient

from app.core.deps import get_current_user
from app.databases.timestampdb.intelligence import MetricBaseline
from app.db.database import get_db
from app.db.models import DroughtScore, User
from app.main import app
from app.services.features import drought_job
from app.services.features.drought_job import (
    SKIP_NO_LST,
    SKIP_NO_LST_BASELINE,
    SKIP_NO_NDVI,
    SKIP_RAIN_WINDOW,
    SKIP_SPI_HISTORY,
    _Skip,
    _score_region,
    calendar_window,
    resolve_severity,
    week_ending,
)
from app.services.features.drought_service import (
    SEVERITIES,
    DroughtService,
    _regularized_gamma_p,
)

S = DroughtService


# --- scaling ---------------------------------------------------------------


@pytest.mark.parametrize("ndvi, expected", [(-1, 0), (0, 50), (1, 100), (0.5, 75)])
def test_ndvi_scaling(ndvi, expected):
    assert S.compute_scaled_ndvi(ndvi) == pytest.approx(expected)


@pytest.mark.parametrize("spi, expected", [(-3, 0), (0, 50), (3, 100), (-1.5, 25)])
def test_spi_scaling(spi, expected):
    assert S.compute_scaled_spi(spi) == pytest.approx(expected)


@pytest.mark.parametrize("anomaly, expected", [(-5, 100), (0, 50), (5, 0), (2.5, 25)])
def test_lst_is_reverse_scaled(anomaly, expected):
    # Hotter than normal is a drought signal, so it must LOWER the score.
    assert S.compute_scaled_lst(anomaly, anomaly_min=-5, anomaly_max=5) == pytest.approx(expected)


def test_lst_uses_configured_bounds_by_default():
    assert S.compute_scaled_lst(0.0) == pytest.approx(50.0)


@pytest.mark.parametrize(
    "fn, value, expected",
    [
        (S.compute_scaled_ndvi, -7.0, 0.0),
        (S.compute_scaled_ndvi, 3.0, 100.0),
        (S.compute_scaled_spi, -9.0, 0.0),
        (S.compute_scaled_spi, 9.0, 100.0),
        (S.compute_scaled_lst, 40.0, 0.0),
        (S.compute_scaled_lst, -40.0, 100.0),
    ],
)
def test_out_of_range_inputs_are_clamped(fn, value, expected):
    assert fn(value) == pytest.approx(expected)


@pytest.mark.parametrize("fn", [S.compute_scaled_ndvi, S.compute_scaled_spi, S.compute_scaled_lst])
def test_missing_input_stays_missing(fn):
    # None must never become 0 or 50: missing is not "normal".
    assert fn(None) is None


@pytest.mark.parametrize("fn", [S.compute_scaled_ndvi, S.compute_scaled_spi, S.compute_scaled_lst])
@pytest.mark.parametrize("bad", ["0.4", True, [0.1]])
def test_malformed_input_is_rejected_not_coerced(fn, bad):
    with pytest.raises(TypeError):
        fn(bad)


@pytest.mark.parametrize("fn", [S.compute_scaled_ndvi, S.compute_scaled_spi, S.compute_scaled_lst])
@pytest.mark.parametrize("bad", [math.nan, math.inf, -math.inf])
def test_non_finite_input_is_rejected(fn, bad):
    with pytest.raises(ValueError):
        fn(bad)


# --- composite -------------------------------------------------------------


def test_weights_are_exactly_40_40_20():
    # Isolate each component: only one at 100, the others at 0.
    assert S.combine_scaled(100, 0, 0) == 40
    assert S.combine_scaled(0, 100, 0) == 40
    assert S.combine_scaled(0, 0, 100) == 20
    assert S.combine_scaled(100, 100, 100) == 100


def test_composite_from_raw_inputs():
    # NDVI 0.2 → 60, SPI -1 → 33.33.., LST +2 °C → 30.
    # 0.4·60 + 0.4·33.333 + 0.2·30 = 24 + 13.333 + 6 = 43.33 → 43
    assert S.compute_drought_score(0.2, -1.0, 2.0) == 43


def test_composite_is_an_int_within_bounds_for_extremes():
    for args in [(-1, -3, 5), (1, 3, -5), (-9, -9, 99), (9, 9, -99)]:
        score = S.compute_drought_score(*args)
        assert isinstance(score, int)
        assert 0 <= score <= 100


def test_composite_refuses_a_missing_component():
    with pytest.raises(ValueError, match="spi"):
        S.compute_drought_score(0.3, None, 1.0)


# --- severity --------------------------------------------------------------


@pytest.mark.parametrize(
    "score, label",
    [
        (100, "Normal"), (80, "Normal"),
        (79, "Watch"), (60, "Watch"),
        (59, "Moderate"), (40, "Moderate"),
        (39, "Severe"), (20, "Severe"),
        (19, "Extreme"), (0, "Extreme"),
    ],
)
def test_severity_boundaries(score, label):
    assert S.classify_severity(score) == label


@pytest.mark.parametrize("score", [-1, 101, 250])
def test_severity_rejects_out_of_range(score):
    with pytest.raises(ValueError):
        S.classify_severity(score)


# --- single-step hysteresis helper -----------------------------------------


def test_apply_hysteresis_single_step():
    assert S.apply_hysteresis(None, "Severe") == "Severe"
    assert S.apply_hysteresis("Normal", "Normal") == "Normal"
    assert S.apply_hysteresis("Normal", "Severe") == "Normal"


def test_apply_hysteresis_rejects_unknown_labels():
    with pytest.raises(ValueError):
        S.apply_hysteresis("Normal", "Drought")
    with pytest.raises(ValueError):
        S.apply_hysteresis("normal", "Severe")


# --- two-week hysteresis ---------------------------------------------------

W1 = date(2026, 7, 5)  # a Sunday
W2 = W1 + timedelta(days=7)
W3 = W2 + timedelta(days=7)


def _run_weeks(scores: list[tuple[date, int]]) -> list[str]:
    """Replay weekly scores through resolve_severity the way the job does."""
    finals: list[str] = []
    prev = None  # (final, score, date)
    for day, score in scores:
        final = resolve_severity(
            raw_severity=S.classify_severity(score),
            score_date=day,
            previous_severity=prev[0] if prev else None,
            previous_score=prev[1] if prev else None,
            previous_score_date=prev[2] if prev else None,
        )
        finals.append(final)
        prev = (final, score, day)
    return finals


def test_one_week_of_severe_does_not_change_the_tier():
    assert _run_weeks([(W1, 85), (W2, 30)]) == ["Normal", "Normal"]


def test_two_consecutive_weeks_of_severe_change_the_tier():
    assert _run_weeks([(W1, 85), (W2, 30), (W3, 25)]) == ["Normal", "Normal", "Severe"]


def test_a_gap_week_is_not_consecutive():
    # Severe, then nothing for a week, then Severe: not two consecutive weeks.
    gap = W2 + timedelta(days=14)
    assert _run_weeks([(W1, 85), (W2, 30), (gap, 25)]) == ["Normal", "Normal", "Normal"]


def test_alternating_readings_never_flap():
    weeks = [(W1 + timedelta(days=7 * i), s) for i, s in enumerate([85, 30, 85, 30, 85])]
    assert _run_weeks(weeks) == ["Normal"] * 5


def test_two_different_new_tiers_do_not_combine_into_a_change():
    # Severe then Moderate: two non-Normal weeks, but not the SAME tier twice.
    assert _run_weeks([(W1, 85), (W2, 30), (W3, 45)]) == ["Normal", "Normal", "Normal"]


def test_first_ever_score_takes_its_raw_tier():
    assert _run_weeks([(W1, 10)]) == ["Extreme"]


# --- weekly grid -----------------------------------------------------------


def test_week_ending_snaps_to_sunday_on_or_before():
    assert week_ending(date(2026, 7, 26)) == date(2026, 7, 26)  # Sunday
    assert week_ending(date(2026, 7, 27)) == date(2026, 7, 26)  # Monday
    assert week_ending(date(2026, 8, 1)) == date(2026, 7, 26)   # Saturday


def test_calendar_window_handles_leap_day():
    assert calendar_window(date(2024, 2, 29), 2023, 30) == (date(2023, 1, 30), date(2023, 2, 28))
    start, end = calendar_window(date(2026, 7, 26), 2016, 30)
    assert (end - start).days == 29 and end == date(2016, 7, 26)


# --- SPI -------------------------------------------------------------------


@pytest.mark.parametrize("x", [0.1, 1.0, 2.5, 7.0, 20.0])
def test_gamma_cdf_matches_closed_forms(x):
    # a=1: exponential. a=3: 1 - e^-x (1 + x + x²/2). a=0.5: erf(√x).
    assert _regularized_gamma_p(1.0, x) == pytest.approx(1 - math.exp(-x), abs=1e-12)
    assert _regularized_gamma_p(3.0, x) == pytest.approx(
        1 - math.exp(-x) * (1 + x + x * x / 2), abs=1e-12
    )
    assert _regularized_gamma_p(0.5, x) == pytest.approx(math.erf(math.sqrt(x)), abs=1e-12)


REFERENCE = [12.0, 30.5, 8.2, 45.0, 22.1, 17.4, 60.3, 5.9, 27.8, 33.6]


def test_spi_requires_the_minimum_record():
    assert S.compute_spi(20.0, REFERENCE[:9], min_years=10) is None
    assert S.compute_spi(20.0, REFERENCE, min_years=10) is not None


def test_spi_is_monotonic_in_rainfall():
    values = [S.compute_spi(x, REFERENCE, min_years=10) for x in (2, 10, 22, 40, 90)]
    assert values == sorted(values)
    assert values[0] < -1 and values[-1] > 1


def test_spi_near_zero_at_a_typical_total():
    median = sorted(REFERENCE)[len(REFERENCE) // 2]
    assert abs(S.compute_spi(median, REFERENCE, min_years=10)) < 0.4


def test_zero_rain_where_it_always_rains_is_dry():
    assert S.compute_spi(0.0, REFERENCE, min_years=10) < -1.5


def test_spi_refuses_degenerate_references():
    # Rain in only two of ten years: not enough to fit a shape.
    assert S.compute_spi(5.0, [0.0] * 8 + [3.0, 4.0], min_years=10) is None
    # Identical non-zero totals have no spread.
    assert S.compute_spi(5.0, [7.0] * 10, min_years=10) is None


def test_spi_rejects_negative_rainfall():
    with pytest.raises(ValueError):
        S.compute_spi(-1.0, REFERENCE, min_years=10)


# --- per-district job step -------------------------------------------------

D = date(2026, 7, 26)


def _baseline(month: int, mean: float = 40.0) -> MetricBaseline:
    return MetricBaseline(
        region_id="R1", metric="lst_day_c", dataset="mod11a2", period_type="month",
        period_key=month, mean_value=mean, stddev_value=2.0, is_sufficient=True,
        sample_years=10, calculation_version="b1",
    )


def _rain(current_days: int = 30, years: int = 10) -> dict[int, tuple[int, float]]:
    rain = {D.year: (current_days, 25.0)}
    for i, total in enumerate(REFERENCE[:years]):
        rain[D.year - 1 - i] = (30, total)
    return rain


def _score(**overrides):
    kwargs = dict(
        region_id="R1",
        score_date=D,
        ndvi=(0.3, date(2026, 7, 12)),
        lst=(42.0, date(2026, 7, 20)),
        baselines={("R1", 7): _baseline(7)},
        rain=_rain(),
        window_days=30,
        previous=None,
    )
    kwargs.update(overrides)
    return _score_region(**kwargs)


def test_complete_inputs_produce_a_scored_row():
    row = _score()
    assert not isinstance(row, _Skip)
    assert 0 <= row["drought_score"] <= 100
    assert row["severity"] in SEVERITIES
    assert row["lst_anomaly_c"] == pytest.approx(2.0)
    assert row["spi_reference_years"] == 10
    # The stored score is reproducible from the stored scaled components.
    assert row["drought_score"] == S.combine_scaled(
        row["ndvi_scaled"], row["spi_scaled"], row["lst_scaled"]
    )


@pytest.mark.parametrize(
    "overrides, reason",
    [
        ({"ndvi": None}, SKIP_NO_NDVI),
        ({"lst": None}, SKIP_NO_LST),
        ({"baselines": {}}, SKIP_NO_LST_BASELINE),
        ({"rain": _rain(current_days=19)}, SKIP_RAIN_WINDOW),
        ({"rain": _rain(years=2)}, SKIP_SPI_HISTORY),
        ({"rain": {}}, SKIP_RAIN_WINDOW),
    ],
)
def test_missing_inputs_skip_the_district(overrides, reason):
    outcome = _score(**overrides)
    assert isinstance(outcome, _Skip)
    assert outcome.reason == reason


def test_incomplete_reference_years_do_not_count():
    rain = _rain()
    for year in list(rain)[1:6]:
        rain[year] = (27, rain[year][1])  # 3 days missing in five reference years
    outcome = _score(rain=rain)
    assert isinstance(outcome, _Skip) and outcome.reason == SKIP_SPI_HISTORY


def test_insufficient_lst_baseline_is_not_used():
    weak = _baseline(7)
    weak.is_sufficient = False
    outcome = _score(baselines={("R1", 7): weak})
    assert isinstance(outcome, _Skip) and outcome.reason == SKIP_NO_LST_BASELINE


def test_job_step_applies_hysteresis_from_the_stored_previous_row():
    fresh = _score()
    raw = fresh["severity"]
    # A previous week at a different, very healthy tier holds the change back.
    previous = DroughtScore(
        region_id="R1", score_date=D - timedelta(days=7), drought_score=95, severity="Normal",
        calculation_version="d1",
    )
    held = _score(previous=previous)
    assert raw != "Normal"
    assert held["severity"] == "Normal"
    assert held["previous_severity"] == "Normal"
    assert held["drought_score"] == fresh["drought_score"]


# --- API -------------------------------------------------------------------


class _NoDB:
    """Any use of the session in these tests is a bug."""

    def __getattr__(self, name):
        raise AssertionError(f"database touched: {name}")


async def _no_db():
    yield _NoDB()


def _user(role: str) -> User:
    return User(id="u1", username=f"{role}-user", email=f"{role}@x.test", role=role, is_active=True)


@pytest.fixture
def client():
    app.dependency_overrides[get_db] = _no_db
    yield TestClient(app)
    app.dependency_overrides.clear()


def test_routes_are_registered(client):
    paths = {(tuple(sorted(r.methods)), r.path) for r in app.routes if hasattr(r, "methods")}
    assert (("POST",), "/api/v1/features/drought/compute") in paths
    assert (("GET",), "/api/v1/features/drought/") in paths
    assert (("GET",), "/api/v1/features/drought/{region_id}") in paths


def test_get_compute_is_not_a_region_lookup(client):
    app.dependency_overrides[get_current_user] = lambda: _user("admin")
    response = client.get("/api/v1/features/drought/compute")
    assert response.status_code == 405
    assert response.headers["allow"] == "POST"


def test_compute_requires_authentication(client):
    assert client.post("/api/v1/features/drought/compute").status_code == 401


@pytest.mark.parametrize("role", ["user", "operator"])
def test_compute_is_admin_only(client, role):
    app.dependency_overrides[get_current_user] = lambda: _user(role)
    assert client.post("/api/v1/features/drought/compute").status_code == 403


def test_reads_require_authentication(client):
    assert client.get("/api/v1/features/drought/").status_code == 401
    assert client.get("/api/v1/features/drought/40308").status_code == 401


def test_malformed_region_id_is_rejected_before_any_query(client):
    app.dependency_overrides[get_current_user] = lambda: _user("user")
    assert client.get("/api/v1/features/drought/bad%20id%3B").status_code == 422


def test_compute_rejects_a_future_date(client, monkeypatch):
    app.dependency_overrides[get_current_user] = lambda: _user("admin")

    async def fake_run(score_date, db=None, region_ids=None):
        raise ValueError("score_date 2999-01-01 is in the future")

    monkeypatch.setattr("app.api.v1.endpoints.drought.run_drought_computation", fake_run)
    response = client.post("/api/v1/features/drought/compute?score_date=2999-01-01")
    assert response.status_code == 422


def test_module_constants():
    assert drought_job.CALCULATION_VERSION
    assert set(SEVERITIES) == {"Normal", "Watch", "Moderate", "Severe", "Extreme"}


# --- history + list fields (added for the dashboard) ----------------------


def test_history_route_is_registered_and_gated(client):
    paths = {(tuple(sorted(r.methods)), r.path) for r in app.routes if hasattr(r, "methods")}
    assert (("GET",), "/api/v1/features/drought/{region_id}/history") in paths
    assert client.get("/api/v1/features/drought/40308/history").status_code == 401


def test_history_rejects_an_inverted_window(client):
    app.dependency_overrides[get_current_user] = lambda: _user("user")
    response = client.get(
        "/api/v1/features/drought/40308/history?start=2026-08-01&end=2026-07-01"
    )
    assert response.status_code == 422


def test_list_items_expose_raw_inputs():
    from app.api.v1.endpoints.drought import DroughtScoreListItem

    fields = DroughtScoreListItem.model_fields
    assert {"ndvi_value", "spi_value", "lst_anomaly_c"} <= set(fields)


# --- country-wide LST drift (calculation d2) -------------------------------


def _baselines_for(regions, mean: float = 40.0) -> dict:
    out = {}
    for region in regions:
        for month in range(1, 13):
            b = _baseline(month, mean)
            b.region_id = region
            out[(region, month)] = b
    return out


def test_drift_is_the_mean_anomaly_across_districts_and_composites():
    baselines = _baselines_for(["R1", "R2"])
    composites = [
        ("R1", 36.0, date(2025, 9, 1)),   # -4
        ("R2", 38.0, date(2025, 12, 1)),  # -2
        ("R1", 37.0, date(2026, 7, 20)),  # -3
    ]
    assert drought_job.lst_drift(composites, baselines) == pytest.approx(-3.0)


def test_drift_skips_composites_without_a_sufficient_baseline():
    baselines = _baselines_for(["R1"])
    baselines[("R1", 12)].is_sufficient = False
    composites = [
        ("R1", 36.0, date(2025, 9, 1)),   # -4, counted
        ("R1", 10.0, date(2025, 12, 1)),  # insufficient baseline, ignored
        ("R2", 10.0, date(2026, 1, 1)),   # no baseline at all, ignored
        ("R1", 36.0, date(2026, 7, 20)),  # -4, counted
    ]
    assert drought_job.lst_drift(composites, baselines) == pytest.approx(-4.0)


def test_drift_is_zero_on_too_short_a_history():
    baselines = _baselines_for(["R1"])
    composites = [("R1", 30.0, date(2026, 7, 1)), ("R1", 30.0, date(2026, 7, 20))]
    assert drought_job.lst_drift(composites, baselines) == 0.0
    assert drought_job.lst_drift([], baselines) == 0.0


def test_score_subtracts_the_drift_from_the_lst_anomaly():
    """A district reading 2 C above its baseline while the whole country reads
    3 C below its own is, after the sensor drift, 5 C above normal."""
    plain = _score()
    corrected = _score(drift=-3.0)
    assert plain["lst_anomaly_c"] == pytest.approx(2.0)
    assert corrected["lst_anomaly_c"] == pytest.approx(5.0)
    # Hotter than normal means a lower (worse) LST component.
    assert corrected["lst_scaled"] < plain["lst_scaled"]


def test_drift_window_mirrors_the_training_pipeline():
    """The stored score and the forecast model's label must remove the same
    drift, or the model predicts a class the product would not show."""
    from pathlib import Path

    features_py = Path(__file__).resolve().parents[2] / "ml-pipeline" / "preprocess" / "features.py"
    if not features_py.exists():
        pytest.skip("ml-pipeline package not present")
    text = features_py.read_text(encoding="utf-8")
    assert f"LST_DRIFT_WINDOW_DAYS = {drought_job.LST_DRIFT_WINDOW_DAYS}" in text
    assert f"LST_DRIFT_MIN_DAYS = {drought_job.LST_DRIFT_MIN_DAYS}" in text
    assert drought_job.CALCULATION_VERSION == "d2"
