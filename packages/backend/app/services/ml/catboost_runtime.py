# packages/backend/app/services/ml/catboost_runtime.py
"""Pure-Python evaluator for the exported CatBoost drought model.

Why not import catboost: the API runs as a Vercel Python function, and
catboost plus numpy would add roughly 150 MB to a bundle capped at 250 MB.
A CatBoost model is a list of *oblivious* trees: every node at depth d tests
the same (feature, border) pair, so evaluating a tree is d comparisons that
form a leaf index. No library is needed for that, and loading the compact
JSON artifact takes well under a second.

The artifact is written by packages/ml-pipeline/serving/export_model.py.
That script also checks, on real rows, that this evaluator reproduces
CatBoost's own probabilities.

Post-processing is the decision rule reported in the model card. Default:
softmax, then temperature scaling and per-class offsets (fitted on
validation, never on test). An artifact may instead carry
`decision_rule = {"kind": "persistence_blend", "weight": w}`: the model's
probabilities are blended with today's observed class (the `drought_class`
input feature), p = (1 - w) * model + w * onehot(today). The weight was
chosen by rolling-origin validation (2021, 2022, 2023 folds), where it beat
both the model alone and persistence alone; see the model card.

With a blend rule, a non-zero `class_bias` is a class-prior correction applied
to the model's probabilities *before* the blend: p_c ∝ p_c × exp(class_bias_c).
A model trained with class weights w_c over-predicts the rare classes by
w_c; class_bias_c = −alpha_c × ln(w_c) removes a chosen share alpha_c of
that, per class (see the model card for how alpha was chosen). Artifacts
whose class_bias is all zeros (every model before 2026-12) are unaffected.

Score-regression artifacts (`format = "catboost-score-regression-v1"`, from
2026-12) forecast the drought *score* instead of the class. The trees give
the score's change over the horizon (and, with two output dimensions, the
log of its standard deviation); the forecast score is today's score plus
that change, or the climatological score for the target day when today's
score is unknown. Class probabilities are the probability mass of
N(forecast, sd²) inside each class band of the score (the floors 80 / 60 /
40 / 20 that define the classes, as continuous edges 79.5 / 59.5 / 39.5 /
19.5 because the score is rounded). The same prior correction and blend then
apply. Why a regression: the class is a threshold on the score, so a model
of the score learns from every row, not only from the rare rows near a
class boundary, and needs no class weights (see MODEL_INVESTIGATION_2026_12.md).
"""
from __future__ import annotations

import json
import math
from array import array
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Mapping, Optional, Sequence

CLASS_NAMES = ("Normal", "Watch", "Moderate", "Severe", "Extreme")
CLASSIFIER_FORMAT = "catboost-oblivious-v1"
SCORE_REGRESSION_FORMAT = "catboost-score-regression-v1"


@dataclass(frozen=True)
class _Tree:
    features: tuple[int, ...]   # feature index per depth level
    borders: tuple[float, ...]  # split border per depth level
    values: tuple[float, ...]   # leaf values, flattened [leaf][class]


class CatBoostRuntime:
    def __init__(self, artifact: Mapping[str, Any]):
        fmt = artifact.get("format")
        if fmt not in (CLASSIFIER_FORMAT, SCORE_REGRESSION_FORMAT):
            raise ValueError(f"unsupported model artifact format {fmt!r}")
        self.artifact = artifact
        self.is_score_regression = fmt == SCORE_REGRESSION_FORMAT
        self.model_version: str = artifact["model_version"]
        self.features: list[str] = list(artifact["features"])
        self.classes: list[int] = [int(c) for c in artifact["classes"]]
        self.scale: float = float(artifact["scale"])
        self.bias: list[float] = [float(b) for b in artifact["bias"]]
        # Outputs per leaf: one per class for a classifier; for a score
        # regression one (the change) or two (the change, log sd).
        self.n_dims = len(self.bias) if self.is_score_regression else len(self.classes)
        if self.is_score_regression:
            sm = artifact["score_model"]
            if sm.get("target") != "score_change" or self.n_dims not in (1, 2):
                raise ValueError("unsupported score model")
            self._score_index = self.features.index(sm["base_feature"])
            self._fallback_index = self.features.index(sm["fallback_feature"])
            self.sigma: Optional[float] = float(sm["sigma"]) if self.n_dims == 1 else None
            self.sigma_scale: float = float(sm.get("sigma_scale", 1.0))
            self.band_edges: tuple[float, ...] = tuple(float(e) for e in sm["band_edges"])
            self.min_probability: float = float(sm["min_probability"])
            if len(self.band_edges) != len(CLASS_NAMES) - 1 or sorted(self.band_edges, reverse=True) != list(self.band_edges):
                raise ValueError("band_edges must be the four class floors, highest first")
        self.temperature: float = float(artifact.get("temperature", 1.0))
        self.class_bias: list[float] = [float(b) for b in artifact.get("class_bias", [0.0] * len(CLASS_NAMES))]
        rule = artifact.get("decision_rule") or {}
        if rule and rule.get("kind") != "persistence_blend":
            raise ValueError(f"unsupported decision rule {rule.get('kind')!r}")
        self.blend_weight: Optional[float] = float(rule["weight"]) if rule else None
        self._today_index: Optional[int] = (
            self.features.index(rule.get("feature", "drought_class")) if rule else None
        )
        self.trees = [
            _Tree(tuple(t["f"]), tuple(float(b) for b in t["b"]), tuple(float(v) for v in t["v"]))
            for t in artifact["trees"]
        ]

    @classmethod
    def from_file(cls, path: Path) -> "CatBoostRuntime":
        return cls(json.loads(Path(path).read_text()))

    # -- raw model ------------------------------------------------------------
    def raw_scores(self, row: Sequence[Optional[float]]) -> list[float]:
        """Sum of leaf values per class, scaled and biased (CatBoost's raw formula)."""
        # CatBoost compares features as 32-bit floats against 32-bit borders.
        # Comparing the 64-bit value instead sends a value that rounds to
        # exactly the border down the other branch (seen 2026-12-04: -8.5777...776
        # is > the border as a double, == it as a float32). array("f") rounds
        # like CatBoost's float cast: NaN stays NaN, overflow becomes +-inf.
        row = array("f", [math.nan if v is None else v for v in row])
        totals = [0.0] * self.n_dims
        for tree in self.trees:
            leaf = 0
            for depth, (f, border) in enumerate(zip(tree.features, tree.borders)):
                v = row[f]
                # NaN / missing never satisfies "value > border" (CatBoost's
                # Min / AsFalse / AsIs treatment for this model).
                if v == v and v > border:
                    leaf |= 1 << depth
            base = leaf * self.n_dims
            for k in range(self.n_dims):
                totals[k] += tree.values[base + k]
        return [self.scale * t + b for t, b in zip(totals, self.bias)]

    def predict_proba_raw(self, row: Sequence[Optional[float]]) -> list[float]:
        """Probabilities over all five classes, before the decision rule.

        Classifier: as CatBoost's predict_proba would give. Score regression:
        the band probabilities of the forecast score (see predict_score).
        """
        if self.is_score_regression:
            mean, sd = self.predict_score(row)
            return self.band_probabilities(mean, sd)
        return self._expand(_softmax(self.raw_scores(row)))

    # -- score regression -----------------------------------------------------
    def predict_score(self, row: Sequence[Optional[float]]) -> tuple[float, float]:
        """Forecast drought score at the horizon and its standard deviation."""
        raw = self.raw_scores(row)
        today = row[self._score_index]
        if today is not None and today == today:
            mean = float(today) + raw[0]
        else:
            # Today's score is unknown (an input missing): the model's change
            # has nothing to apply to, so the climatological score for the
            # target day is the forecast, with the same spread.
            fallback = row[self._fallback_index]
            if fallback is None or fallback != fallback:
                raise ValueError("score forecast needs drought_score or score_clim_ahead")
            mean = float(fallback)
        sd = self.sigma if self.sigma is not None else self.sigma_scale * math.exp(raw[1])
        return mean, sd

    def band_probabilities(self, mean: float, sd: float) -> list[float]:
        """P(score in each class band) under N(mean, sd²), floored and renormalised."""
        # Upper-tail mass above each floor, highest floor first: 1 - Phi(z).
        above = [0.5 * math.erfc((e - mean) / (sd * math.sqrt(2.0))) for e in self.band_edges]
        mass = [above[0]] + [above[i + 1] - above[i] for i in range(len(above) - 1)] + [1.0 - above[-1]]
        mass = [max(m, self.min_probability) for m in mass]
        total = sum(mass)
        return [m / total for m in mass]

    # -- served decision rule -------------------------------------------------
    def predict_proba(self, row: Sequence[Optional[float]]) -> list[float]:
        """Served probabilities over the five classes (see the module docstring)."""
        if self.blend_weight is not None:
            p = self.prior_corrected(self.predict_proba_raw(row))
            today = row[self._today_index]
            if today is None or today != today:
                return p  # no observed class today: the model alone
            w = self.blend_weight
            k = int(round(today))
            return [(1 - w) * pi + (w if c == k else 0.0) for c, pi in enumerate(p)]
        # Same arithmetic as training/evaluate.py (apply_temperature, then
        # apply_bias), including its 1e-12 floor, so served probabilities equal
        # the ones the reported test metrics were computed from.
        p = self.predict_proba_raw(row)
        logits = [math.log(max(pi, 1e-12)) / self.temperature + b for pi, b in zip(p, self.class_bias)]
        return _softmax(logits)

    def prior_corrected(self, p: list[float]) -> list[float]:
        """p_c × exp(class_bias_c), renormalised; unchanged when every offset is 0.

        Multiplicative, so a class the model never predicts (probability 0)
        stays at exactly 0.
        """
        if not any(self.class_bias):
            return p
        q = [pi * math.exp(b) for pi, b in zip(p, self.class_bias)]
        total = sum(q)
        return [qi / total for qi in q]

    def vector(self, features: Mapping[str, Optional[float]]) -> list[Optional[float]]:
        missing = [f for f in self.features if f not in features]
        if missing:
            raise ValueError(f"missing features: {missing}")
        return [None if features[f] is None else float(features[f]) for f in self.features]

    def predict(self, features: Mapping[str, Optional[float]]) -> dict[str, Any]:
        row = self.vector(features)
        proba = self.predict_proba(row)
        k = max(range(len(proba)), key=proba.__getitem__)
        out = {
            "predicted_class": k,
            "class_name": CLASS_NAMES[k],
            "confidence": proba[k],
            "probabilities": dict(zip(CLASS_NAMES, proba)),
        }
        if self.is_score_regression:
            out["forecast_score"], out["forecast_score_sd"] = self.predict_score(row)
        return out

    def _expand(self, p: list[float]) -> list[float]:
        full = [0.0] * len(CLASS_NAMES)
        for cls, pi in zip(self.classes, p):
            full[cls] = pi
        return full


def _softmax(logits: Sequence[float]) -> list[float]:
    m = max(logits)
    e = [math.exp(x - m) for x in logits]
    s = sum(e)
    return [x / s for x in e]
