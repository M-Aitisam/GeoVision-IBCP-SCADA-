"""ML Intelligence admin endpoints — what they promise about honesty.

* The specification constants must match scripts/train_xgboost.py.
* The pipeline report is used only when it belongs to the deployed model.
* No response carries an absolute filesystem path.
* Training state comes from GitHub's run state, with no invented progress.
"""
from __future__ import annotations

import re
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.api.v1.endpoints import ml_admin
from app.core.deps import get_current_user
from app.db.database import get_db
from app.db.models import User
from app.main import app
from app.services.ml.retrain_control import training_state

TRAIN_SCRIPT = Path(__file__).resolve().parents[2] / "ml-pipeline" / "scripts" / "train_xgboost.py"


def _user(role: str) -> User:
    return User(id=f"id-{role}", username=role, email=f"{role}@example.org", role=role, is_active=True, hashed_password="$2b$12$x")


class _Empty:
    async def execute(self, _stmt):
        return self

    def scalars(self):
        return self

    def all(self):
        return []

    def __iter__(self):
        return iter([])


@pytest.fixture
def client():
    yield TestClient(app)
    app.dependency_overrides.clear()


def _as(role: str):
    async def fake_db():
        yield _Empty()

    app.dependency_overrides[get_current_user] = lambda: _user(role)
    app.dependency_overrides[get_db] = fake_db


@pytest.mark.skipif(not TRAIN_SCRIPT.exists(), reason="ml-pipeline not present")
def test_specification_matches_the_training_script():
    src = TRAIN_SCRIPT.read_text(encoding="utf-8")
    p = ml_admin.XGBOOST_SPEC["params"]
    assert re.search(rf"n_estimators={p['n_estimators']}\b", src)
    assert re.search(rf"max_depth={p['max_depth']}\b", src)
    assert re.search(rf"learning_rate={p['learning_rate']}\b", src)
    assert "StratifiedKFold" in src


def test_pipeline_report_rejected_when_from_another_run(tmp_path, monkeypatch):
    (tmp_path / "catboost_metrics.json").write_text('{"seed": 1, "best_iteration": 10}')
    monkeypatch.setattr(ml_admin, "_PIPELINE_RESULTS", tmp_path)
    out = ml_admin._pipeline_report({"model": "CatBoost", "kept_seed": 43, "best_iteration": 357})
    assert out["available"] is False
    assert "different training run" in out["reason"]


def test_pipeline_report_used_when_it_matches(tmp_path, monkeypatch):
    (tmp_path / "catboost_metrics.json").write_text(
        '{"seed": 43, "best_iteration": 357, "class_names": ["Normal"],'
        ' "test": {"n_samples": 5, "accuracy": 0.6, "confusion_matrix": [[3, 2]]},'
        ' "learning_curve": {"metric": "loss", "training": [1, 0.9], "validation": [1.1, 1.0]}}'
    )
    monkeypatch.setattr(ml_admin, "_PIPELINE_RESULTS", tmp_path)
    out = ml_admin._pipeline_report({"model": "CatBoost", "kept_seed": 43, "best_iteration": 357})
    assert out["available"] is True
    assert out["splits"]["test_served"]["n_samples"] == 5
    assert out["learning_curve"]["training"] == [1, 0.9]


def test_missing_report_says_so_without_a_path(tmp_path, monkeypatch):
    monkeypatch.setattr(ml_admin, "_PIPELINE_RESULTS", tmp_path)
    out = ml_admin._pipeline_report({"model": "CatBoost"})
    assert out["available"] is False
    assert str(tmp_path) not in out["reason"]


@pytest.mark.parametrize(
    "status,conclusion,expected",
    [
        ("queued", None, "QUEUED"),
        ("in_progress", None, "TRAINING"),
        ("completed", "success", "COMPLETED"),
        ("completed", "failure", "FAILED"),
        ("completed", "cancelled", "FAILED"),
        ("weird", None, "UNKNOWN"),
    ],
)
def test_training_state_mapping(status, conclusion, expected):
    assert training_state(status, conclusion) == expected


def test_overview_requires_operator(client):
    _as("user")
    assert client.get("/api/v1/ml/admin/overview").status_code == 403


def test_overview_never_leaks_an_absolute_path(client):
    _as("admin")
    response = client.get("/api/v1/ml/admin/overview")
    assert response.status_code == 200
    text = response.text
    assert not re.search(r"[A-Za-z]:\\\\", text), "Windows path in response"
    assert "/home/" not in text and "/Users/" not in text
    body = response.json()
    # The specification model has no artifact in the test checkout.
    assert body["specification"]["status"] in ("NOT_TRAINED", "TRAINED")
    assert body["cross_validation"]["available"] is False


def test_training_runs_not_configured_is_explicit(client, monkeypatch):
    _as("admin")
    monkeypatch.setattr(ml_admin, "dispatch_configured", lambda: False)
    body = client.get("/api/v1/ml/admin/training-runs").json()
    assert body["configured"] is False
    assert body["runs"] == []
    assert "not tracked" in body["detail"]


class _Rt:
    def __init__(self, artifact):
        self.artifact = artifact


def test_forecast_rule_is_read_from_the_deployed_artifact():
    """The admin page states the rule the deployed artifact actually serves, nothing assumed."""
    blend = {"kind": "persistence_blend", "weight": 0.2}
    plain = ml_admin._describe_rule(_Rt({"format": "catboost-oblivious-v1", "temperature": 1.0,
                                         "class_bias": [0.0] * 5, "decision_rule": blend}))
    assert plain == "class probabilities; blended 20% with today's class; then the most probable class"
    tuned = ml_admin._describe_rule(_Rt({"format": "catboost-oblivious-v1", "temperature": 0.94,
                                         "class_bias": [-1.4, 0.0, -0.2, -1.4, 0.0], "decision_rule": blend}))
    assert "temperature 0.94" in tuned and "Normal -1.40" in tuned and "Moderate -0.20" in tuned
    reg = ml_admin._describe_rule(_Rt({"format": "catboost-score-regression-v1", "score_model": {"sigma": 5.5},
                                       "class_bias": [0.5, 0.0, 0.0, 1.0, 0.0],
                                       "decision_rule": {"kind": "persistence_blend", "weight": 0.1}}))
    assert "sd 5.50" in reg and "Normal ×1.65" in reg and "Severe ×2.72" in reg and "blended 10%" in reg
    assert "temperature" not in reg
