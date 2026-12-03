# packages/ml-pipeline/training/diagnose_shift.py
"""Why the deployed CatBoost loses to persistence on test: the numbers.

    python -m training.diagnose_shift

Read-only. Scores the deployed model (models/trained/catboost_model.cbm with
the served decision rule from drought_catboost_v2.json: temperature, then
class offsets, both fitted on validation) against persistence on the same
rows, and measures what changed between the training years and the test
years. Nothing here is fitted on test; test is only scored.

Writes results/diagnosis/diagnosis.json, which MODEL_IMPROVEMENT_REPORT.md
quotes. The future-data truncation test is not repeated here: it is
training/leakage_audit.py (results/after_fix/leakage_audit.json).
"""
from __future__ import annotations

import json

import numpy as np
import pandas as pd
from sklearn.metrics import confusion_matrix, f1_score, precision_recall_fscore_support

from preprocess.config import PACKAGE_DIR, TARGET_COLUMN
from preprocess.target import CLASS_NAMES, classify, drought_score
from training import evaluate
from training.data import TRAINED_DIR, load_splits

ARTIFACT = PACKAGE_DIR.parents[0] / "backend" / "app" / "services" / "ml" / "artifacts" / "drought_catboost_v2.json"
OUT_DIR = PACKAGE_DIR / "results" / "diagnosis"
SPLITS = ("training", "validation", "test")
# compare.py's persistence rule: a row with no class today falls back to the
# most common training class (Moderate).
PERSISTENCE_FALLBACK = 2
CLASS_FLOORS = np.array([20, 40, 60, 80])


def macro_f1(y: np.ndarray, pred: np.ndarray) -> float:
    present = sorted(set(y.tolist()))
    return float(f1_score(y, pred, labels=present, average="macro", zero_division=0))


def per_class(y: np.ndarray, pred: np.ndarray) -> dict:
    p, r, f, s = precision_recall_fscore_support(y, pred, labels=range(4), zero_division=0)
    return {CLASS_NAMES[c]: {"precision": float(p[c]), "recall": float(r[c]), "f1": float(f[c]),
                             "support": int(s[c])} for c in range(4)}


class Served:
    """The deployed model with exactly the decision rule the API applies."""

    def __init__(self) -> None:
        from catboost import CatBoostClassifier

        card = json.loads(ARTIFACT.read_text())
        self.features = card["features"]
        self.temperature = card["temperature"]
        self.bias = np.array(card["class_bias"])
        self.model = CatBoostClassifier()
        self.model.load_model(str(TRAINED_DIR / "catboost_model.cbm"))

    def predict(self, frame: pd.DataFrame) -> np.ndarray:
        proba = evaluate.pad_proba(self.model.predict_proba(frame[self.features]),
                                   np.asarray(self.model.classes_))
        return evaluate.apply_bias(evaluate.apply_temperature(proba, self.temperature), self.bias).argmax(1)


def persistence(frame: pd.DataFrame) -> np.ndarray:
    return frame["drought_class"].astype("float64").fillna(PERSISTENCE_FALLBACK).astype(int).to_numpy()


def split_scores(served: Served, splits: dict[str, pd.DataFrame]) -> dict:
    """Q1-Q3: class mix, confusion matrices, and who wins on which rows."""
    out = {}
    for name in SPLITS:
        frame = splits[name]
        y = frame[TARGET_COLUMN].astype(int).to_numpy()
        model, pers = served.predict(frame), persistence(frame)
        changes = y != pers
        wins = {}
        for c in range(4):
            k = y == c
            m_ok, p_ok = model[k] == c, pers[k] == c
            wins[CLASS_NAMES[c]] = {"model_right": float(m_ok.mean()), "persistence_right": float(p_ok.mean()),
                                    "model_only": float((m_ok & ~p_ok).mean()),
                                    "persistence_only": float((~m_ok & p_ok).mean())}
        counts = np.bincount(y, minlength=5)
        out[name] = {
            "rows": int(len(y)),
            "dates": [str(frame.observation_date.min().date()), str(frame.observation_date.max().date())],
            "class_counts": dict(zip(CLASS_NAMES, counts.tolist())),
            "class_share": dict(zip(CLASS_NAMES, (counts / counts.sum()).round(4).tolist())),
            "model": {"accuracy": float((model == y).mean()), "f1_macro": macro_f1(y, model),
                      "per_class": per_class(y, model),
                      "confusion_matrix": confusion_matrix(y, model, labels=range(4)).tolist()},
            "persistence": {"accuracy": float((pers == y).mean()), "f1_macro": macro_f1(y, pers),
                            "per_class": per_class(y, pers),
                            "confusion_matrix": confusion_matrix(y, pers, labels=range(4)).tolist()},
            "wins_by_true_class": wins,
            "class_changes_share": float(changes.mean()),
            "model_right_when_class_changes": float((model[changes] == y[changes]).mean()),
            "model_right_when_class_stays": float((model[~changes] == y[~changes]).mean()),
        }
    return out


def importances(served: Served, validation: pd.DataFrame, top: int = 20) -> dict:
    """Q4: CatBoost's own importance, plus permutation on validation (never test)."""
    gain = pd.Series(served.model.get_feature_importance(), index=served.features).sort_values(ascending=False)
    frame = validation.reset_index(drop=True)
    y = frame[TARGET_COLUMN].astype(int).to_numpy()
    base = macro_f1(y, served.predict(frame))
    rng = np.random.default_rng(0)
    drops = {}
    for feature in dict.fromkeys(gain.index[:top].tolist() + ["drought_score", "drought_class"]):
        shuffled = frame.copy()
        shuffled[feature] = rng.permutation(shuffled[feature].to_numpy())
        drops[feature] = base - macro_f1(y, served.predict(shuffled))
    return {"prediction_values_change": gain.round(3).to_dict(),
            "permutation_validation_base_f1_macro": base,
            "permutation_validation_f1_drop": dict(sorted(drops.items(), key=lambda kv: -kv[1]))}


def _normal_spells(frame: pd.DataFrame) -> dict:
    lengths = []
    for _, g in frame.sort_values("observation_date").groupby("region_id"):
        run = 0
        for is_normal in (persistence(g) == 0):
            if is_normal:
                run += 1
            elif run:
                lengths.append(run)
                run = 0
        if run:
            lengths.append(run)
    lengths = np.array(lengths or [0])
    return {"spells": int(len(lengths)), "mean_days": float(lengths.mean()),
            "share_lasting_14_days_or_more": float((lengths >= 14).mean())}


def shift(served: Served, splits: dict[str, pd.DataFrame]) -> dict:
    """Q6: what differs between the training years and the test years."""
    frame = pd.concat([splits[s].assign(split=s) for s in SPLITS], ignore_index=True)
    frame["year"] = frame.observation_date.dt.year
    frame["month"] = frame.observation_date.dt.month
    frame["pred"] = served.predict(frame)
    frame["persist"] = persistence(frame)

    by_year = {}
    for year, g in frame.groupby("year"):
        y = g[TARGET_COLUMN].astype(int).to_numpy()
        by_year[int(year)] = {
            "rows": int(len(g)),
            "class_share": dict(zip(CLASS_NAMES[:4], (np.bincount(y, minlength=5)[:4] / len(y)).round(4).tolist())),
            "drought_score_mean": float(g.drought_score.mean()),
            "ndvi_mean": float(g.ndvi.mean()), "spi_3month_mean": float(g.spi_3month.mean()),
            "lst_clim_anomaly_mean": float(g.lst_clim_anomaly.mean()),
            "rainfall_mm_mean": float(g.rainfall_mm.mean()),
            "f1_macro_model": macro_f1(y, g.pred.to_numpy()),
            "f1_macro_persistence": macro_f1(y, g.persist.to_numpy()),
        }

    lst = {kind: frame.pivot_table(index="month", columns="year", values=f"lst_{kind}_c", aggfunc="mean")
           .round(2).to_dict() for kind in ("day", "night")}

    # The part of the LST anomaly every district shares in a given month is
    # what an instrument or orbit drift would add. Removing it shows how much
    # of each split's label depends on that shared component.
    shared = frame.groupby(frame.observation_date.dt.to_period("M"))["lst_clim_anomaly"].transform("mean")
    debiased = classify(drought_score(frame.ndvi, frame.spi_3month, frame.lst_clim_anomaly - shared))
    label_sensitivity = {}
    for name, g in frame.groupby("split"):
        ok = g.drought_class.notna() & debiased[g.index].notna()
        now, alt = g.drought_class[ok].astype(int).to_numpy(), debiased[g.index][ok].astype(int).to_numpy()
        label_sensitivity[name] = {
            "class_changed_share": float((now != alt).mean()),
            "class_share_as_labelled": (np.bincount(now, minlength=5)[:4] / len(now)).round(4).tolist(),
            "class_share_without_shared_lst": (np.bincount(alt, minlength=5)[:4] / len(alt)).round(4).tolist(),
        }

    return {"by_year": by_year, "lst_c_by_month_year": lst,
            "label_sensitivity_to_shared_lst_anomaly": label_sensitivity,
            "normal_spells": {s: _normal_spells(splits[s]) for s in SPLITS}}


def ceiling(splits: dict[str, pd.DataFrame]) -> dict:
    """How good a 14-day score forecast must be for a given test macro F1.

    Takes the true score 14 days ahead, adds Gaussian error of a given sd,
    and classifies with the label's own bands. An upper bound on what any
    model with that forecast error can reach.
    """
    frame = pd.concat([splits[s] for s in SPLITS], ignore_index=True)
    ahead = frame[["region_id", "observation_date", "drought_score"]].copy()
    ahead["observation_date"] -= pd.Timedelta(days=14)
    test = splits["test"].merge(ahead.rename(columns={"drought_score": "score_ahead"}),
                                on=["region_id", "observation_date"], how="left")
    test = test.dropna(subset=["score_ahead", "drought_score"])
    y = test[TARGET_COLUMN].astype(int).to_numpy()
    change = (test.score_ahead - test.drought_score).to_numpy()
    distance = np.min(np.abs(test.drought_score.to_numpy()[:, None] - CLASS_FLOORS), axis=1)
    curve = {}
    for sd in (1, 2, 3, 4, 5, 6, 7):
        noisy = test.score_ahead.to_numpy() + np.random.default_rng(1).normal(0, sd, len(test))
        pred = classify(pd.Series(np.clip(np.round(noisy), 0, 100))).astype(int).to_numpy()
        curve[sd] = {"f1_macro": macro_f1(y, pred), "accuracy": float((pred == y).mean())}
    return {"rows": int(len(test)),
            "persistence_score_rmse": float(np.sqrt(np.mean(change ** 2))),
            "share_within_2_points_of_boundary": float((distance <= 2).mean()),
            "share_within_5_points_of_boundary": float((distance <= 5).mean()),
            "f1_by_forecast_error_sd": curve}


def main() -> None:
    splits = load_splits()
    served = Served()
    result = {
        "artifact": str(ARTIFACT.name),
        "splits": split_scores(served, splits),
        "importance": importances(served, splits["validation"]),
        "shift": shift(served, splits),
        "ceiling": ceiling(splits),
    }
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    path = OUT_DIR / "diagnosis.json"
    path.write_text(json.dumps(result, indent=1))
    for name in SPLITS:
        s = result["splits"][name]
        print(f"{name:10s} model F1-macro {s['model']['f1_macro']:.4f}  persistence {s['persistence']['f1_macro']:.4f}")
    print(f"wrote {path}")


if __name__ == "__main__":
    main()
