# packages/ml-pipeline/tests/test_round3_acceptance.py
"""The round-3 rule decides on significance, ignores classes it cannot judge,
and cannot be re-run, rewritten or pointed at a changed artifact."""
from __future__ import annotations

import copy
import json

import numpy as np
import pytest

from training import round3_acceptance as r3

RULE = copy.deepcopy(r3.RULE)
RULE["bootstrap"]["reps"] = 300
ECE_OK = {"reference": 0.03, "candidate": 0.03}


def _data(n_weeks=52, per_week=400, seed=0):
    rng = np.random.default_rng(seed)
    n = n_weeks * per_week
    y = rng.choice([1, 2, 3], size=n, p=[0.47, 0.47, 0.06])
    weeks = np.repeat(np.arange(n_weeks), per_week)
    return y, weeks, rng


def _noisy(y, rng, error):
    p = y.copy()
    flip = rng.random(len(y)) < error
    p[flip] = rng.choice([1, 2, 3], size=flip.sum())
    return p


def _checks(out):
    return {c["check"].split(" (")[0].split(":")[0]: c for c in out["checks"]}


def test_clearly_better_candidate_is_accepted():
    y, weeks, rng = _data()
    preds = {"reference": _noisy(y, rng, 0.35), "candidate": _noisy(y, rng, 0.15), "no_change": _noisy(y, rng, 0.40)}
    out = r3.decide(y, preds, weeks, ECE_OK, rule=RULE)
    assert out["accepted"], out["checks"]


def test_an_equal_candidate_fails_the_superiority_test():
    y, weeks, rng = _data()
    same = _noisy(y, rng, 0.25)
    out = r3.decide(y, {"reference": same, "candidate": same.copy(), "no_change": _noisy(y, rng, 0.4)},
                    weeks, ECE_OK, rule=RULE)
    assert not out["accepted"]
    assert out["checks"][0]["met"] is False


def test_a_class_with_too_little_support_is_not_assessable_and_does_not_block():
    y, weeks, rng = _data()
    y[:41] = 0  # 41 Normal days, like the round-1 holdout
    ref, cand = _noisy(y, rng, 0.35), _noisy(y, rng, 0.15)
    # Like round 1: the reference is right on 10 of 41 Normal days, the candidate on 1.
    ref[:41], cand[:41] = 1, 1
    ref[:10], cand[:1] = 0, 0
    out = r3.decide(y, {"reference": ref, "candidate": cand, "no_change": _noisy(y, rng, 0.4)},
                    weeks, ECE_OK, rule=RULE)
    normal = next(c for c in out["checks"] if c["check"].startswith("Normal"))
    assert normal["assessable"] is False and normal["met"] is None
    assert out["accepted"]
    assert out["macro_f1_classes"] == ["Watch", "Moderate", "Severe"]


def test_a_real_severe_precision_loss_blocks_acceptance():
    y, weeks, rng = _data()
    ref, cand = _noisy(y, rng, 0.30), _noisy(y, rng, 0.10)
    # The candidate calls Severe on many Moderate days: macro F1 can still rise, Severe precision collapses.
    moderate = np.flatnonzero(y == 2)
    cand[moderate[: len(moderate) // 3]] = 3
    out = r3.decide(y, {"reference": ref, "candidate": cand, "no_change": _noisy(y, rng, 0.4)},
                    weeks, ECE_OK, rule=RULE)
    severe = next(c for c in out["checks"] if c["check"].startswith("Severe"))
    assert severe["assessable"] and severe["met"] is False
    assert not out["accepted"]


def test_worse_calibration_blocks_acceptance():
    y, weeks, rng = _data()
    preds = {"reference": _noisy(y, rng, 0.35), "candidate": _noisy(y, rng, 0.15), "no_change": _noisy(y, rng, 0.4)}
    out = r3.decide(y, preds, weeks, {"reference": 0.02, "candidate": 0.05}, rule=RULE)
    assert not out["accepted"]


def test_window_must_be_fully_labelled():
    days = np.arange(np.datetime64("2026-09-24"), np.datetime64("2027-09-24"))
    regions = [str(i) for i in range(10)]
    dates = np.repeat(days, 10)
    regs = np.tile(regions, len(days))
    assert r3.window_ready(dates, regs, 10)[0]
    ready, why = r3.window_ready(dates[: -10 * 30], regs[: -10 * 30], 10)  # last 30 days missing
    assert not ready and "30 of 365" in why
    assert not r3.window_ready(np.array([], dtype="datetime64[D]"), np.array([]), 10)[0]


@pytest.fixture
def frozen(tmp_path, monkeypatch):
    monkeypatch.setattr(r3, "HERE", tmp_path / "pkg")
    ref = tmp_path / "ref.json"
    cand = tmp_path / "pkg" / "cand.json"
    cand.parent.mkdir()
    ref.write_text('{"model_version": "a"}')
    cand.write_text('{"model_version": "b"}')
    prereg, result = tmp_path / "pre.json", tmp_path / "acc.json"
    r3.freeze(prereg, ref=("a", ref), cand=("b", cand))
    return prereg, result, ref, cand


def test_freeze_records_hashes_and_refuses_to_overwrite(frozen):
    prereg, result, ref, cand = frozen
    doc = json.loads(prereg.read_text())
    assert doc["reference"]["sha256"] == r3.sha256(ref) and doc["rule"] == r3.RULE
    with pytest.raises(SystemExit, match="already exists"):
        r3.freeze(prereg, ref=("a", ref), cand=("b", cand))
    assert r3.check_frozen(prereg, result)["candidate"]["sha256"] == r3.sha256(cand)


def test_a_changed_artifact_or_a_second_reading_is_refused(frozen):
    prereg, result, ref, cand = frozen
    cand.write_text('{"model_version": "retrained"}')
    with pytest.raises(SystemExit, match="candidate artifact"):
        r3.check_frozen(prereg, result)
    cand.write_text('{"model_version": "b"}')
    result.write_text("{}")
    with pytest.raises(SystemExit, match="already read"):
        r3.check_frozen(prereg, result)
