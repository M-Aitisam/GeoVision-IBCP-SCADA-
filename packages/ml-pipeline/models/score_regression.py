# packages/ml-pipeline/models/score_regression.py
"""Drought forecast as a regression of the drought score.

The drought class is a threshold on the drought score (floors 80 / 60 / 40 /
20). The classifier this replaces had to learn those thresholds from rare
rows: Normal is 0.5% of training rows, so it was trained with a 75x class
weight and over-predicted Normal on every validation year. This model learns
the score's change over the forecast horizon from *every* row, with no class
weights, and turns the forecast score into class probabilities with a normal
distribution around it:

    forecast  = today's score + predicted change       (or the climatological
                                                          score for the target
                                                          day if today's score
                                                          is unknown)
    P(class)  = mass of N(forecast, sd^2) inside the class band

sd is the residual standard deviation on the early-stopping window, or, for
`loss_function = RMSEWithUncertainty`, the model's own per-row estimate times
one calibration factor fitted on that window.

The backend evaluator (app/services/ml/catboost_runtime.py, format
"catboost-score-regression-v1") implements the same arithmetic; the export
refuses to write an artifact unless the two agree on real rows.

Chosen by walk-forward validation (training/experiments.py, three yearly
folds, holdout never read); see MODEL_INVESTIGATION_2026_12.md.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import pandas as pd
from scipy.special import erfc

#: Class floors of the rounded score, as continuous edges (a score >= 79.5
#: rounds to >= 80, Normal), highest first. Mirrored in the artifact.
BAND_EDGES = (79.5, 59.5, 39.5, 19.5)
#: Floor on every class probability before renormalising, so a class far
#: from the forecast keeps a tiny non-zero probability (log loss stays finite).
MIN_PROBABILITY = 1e-9
BASE_FEATURE = "drought_score"
FALLBACK_FEATURE = "score_clim_ahead"

PARAMS = dict(depth=6, learning_rate=0.03, l2_leaf_reg=3.0, loss_function="RMSE")


def target_score(frame: pd.DataFrame, horizon_days: int) -> pd.Series:
    """drought_score `horizon_days` after each row, same district, matched by date (not row offset)."""
    k = frame[["region_id", "observation_date", "drought_score"]].copy()
    k["observation_date"] = k["observation_date"] - pd.Timedelta(days=horizon_days)
    k = k.rename(columns={"drought_score": "_target_score"})
    out = frame[["region_id", "observation_date"]].merge(k, on=["region_id", "observation_date"], how="left")
    return pd.Series(out["_target_score"].to_numpy(), index=frame.index, name="target_score")


def early_stopping_split(frame: pd.DataFrame, days: int, horizon_days: int) -> tuple[pd.DataFrame, pd.DataFrame]:
    """The last `days` of `frame` for early stopping; training rows end `horizon_days` before them."""
    d = frame["observation_date"]
    start = d.max() - pd.Timedelta(days=days - 1)
    return frame[d < start - pd.Timedelta(days=horizon_days)], frame[d >= start]


def band_proba(mean: np.ndarray, sd: np.ndarray | float, edges=BAND_EDGES,
               min_probability: float = MIN_PROBABILITY) -> np.ndarray:
    """P(score in each class band) under N(mean, sd^2); columns Normal .. Extreme.

    Same arithmetic as CatBoostRuntime.band_probabilities: upper-tail mass
    above each floor via erfc, differences, floor, renormalise.
    """
    mean = np.asarray(mean, dtype="float64")
    sd = np.broadcast_to(np.asarray(sd, dtype="float64"), mean.shape)
    above = np.stack([0.5 * erfc((e - mean) / (sd * np.sqrt(2.0))) for e in edges], axis=1)
    mass = np.concatenate([above[:, :1], np.diff(above, axis=1), 1.0 - above[:, -1:]], axis=1)
    mass = np.maximum(mass, min_probability)
    return mass / mass.sum(axis=1, keepdims=True)


def forecast_mean(change: np.ndarray, today_score: np.ndarray, fallback: np.ndarray) -> np.ndarray:
    """Today's score plus the change; the climatological score where today's is unknown."""
    today_score = np.asarray(today_score, dtype="float64")
    return np.where(np.isnan(today_score), np.asarray(fallback, dtype="float64"), today_score + change)


@dataclass
class Fitted:
    model: object
    features: list[str]
    heteroscedastic: bool
    sigma: float | None          # constant sd (RMSE)
    sigma_scale: float           # factor on the per-row sd (RMSEWithUncertainty)
    best_iteration: int
    early_stopping: dict

    def change_and_sd(self, X: pd.DataFrame) -> tuple[np.ndarray, np.ndarray]:
        raw = self.model.predict(X[self.features], prediction_type="RawFormulaVal")
        if self.heteroscedastic:
            return raw[:, 0], self.sigma_scale * np.exp(raw[:, 1])
        return np.asarray(raw, dtype="float64"), np.full(len(X), self.sigma)

    def mean_and_sd(self, part: pd.DataFrame) -> tuple[np.ndarray, np.ndarray]:
        change, sd = self.change_and_sd(part)
        return forecast_mean(change, part[BASE_FEATURE].to_numpy("float64"),
                             part[FALLBACK_FEATURE].to_numpy("float64")), sd

    def proba(self, part: pd.DataFrame) -> np.ndarray:
        return band_proba(*self.mean_and_sd(part))


def train(frame: pd.DataFrame, features: list[str], *, horizon_days: int, seed: int,
          params: dict | None = None, iterations: int = 3000, early_stopping_rounds: int = 100,
          early_stopping_days: int = 180, thread_count: int = -1, train_dir: str | None = None) -> Fitted:
    """Fit on `frame` (labelled rows, oldest first), early stopping on its last `early_stopping_days`.

    Rows whose score today or at the horizon is unknown carry no change to
    learn and are left out of the fit (they are still forecast, from the
    climatological score).
    """
    from catboost import CatBoostRegressor, Pool

    frame = frame.copy()
    frame["target_score"] = target_score(frame, horizon_days)
    tr, es = early_stopping_split(frame, early_stopping_days, horizon_days)
    ok_tr = tr["target_score"].notna() & tr[BASE_FEATURE].notna()
    ok_es = es["target_score"].notna() & es[BASE_FEATURE].notna()
    y_tr = (tr["target_score"] - tr[BASE_FEATURE])[ok_tr].to_numpy("float64")
    y_es = (es["target_score"] - es[BASE_FEATURE])[ok_es].to_numpy("float64")
    p = {**PARAMS, **(params or {}), "thread_count": thread_count}
    model = CatBoostRegressor(**p, iterations=iterations, early_stopping_rounds=early_stopping_rounds,
                              use_best_model=True, random_seed=seed, verbose=0, allow_writing_files=train_dir is not None,
                              **({"train_dir": train_dir} if train_dir else {}))
    model.fit(Pool(tr.loc[ok_tr, features], y_tr), eval_set=Pool(es.loc[ok_es, features], y_es))
    hetero = str(p["loss_function"]).startswith("RMSEWithUncertainty")
    raw = model.predict(es.loc[ok_es, features], prediction_type="RawFormulaVal")
    if hetero:
        sigma, scale = None, float(np.sqrt(np.mean(((y_es - raw[:, 0]) / np.exp(raw[:, 1])) ** 2)))
        rmse = float(np.sqrt(np.mean((y_es - raw[:, 0]) ** 2)))
    else:
        sigma, scale = float(np.sqrt(np.mean((y_es - raw) ** 2))), 1.0
        rmse = sigma
    best = int(model.get_best_iteration() if model.get_best_iteration() is not None else model.tree_count_ - 1) + 1
    window = {"start": str(es["observation_date"].min().date()), "end": str(es["observation_date"].max().date()),
              "rows": int(ok_es.sum()), "rmse_change": round(rmse, 4),
              "rmse_no_change": round(float(np.sqrt(np.mean(y_es ** 2))), 4),
              "training_rows": int(ok_tr.sum()),
              "training_window": {"start": str(tr["observation_date"].min().date()),
                                  "end": str(tr["observation_date"].max().date())}}
    return Fitted(model, list(features), hetero, sigma, scale, best, window)
