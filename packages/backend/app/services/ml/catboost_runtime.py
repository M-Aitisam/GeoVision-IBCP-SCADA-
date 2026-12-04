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
"""
from __future__ import annotations

import json
import math
from array import array
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Mapping, Optional, Sequence

CLASS_NAMES = ("Normal", "Watch", "Moderate", "Severe", "Extreme")


@dataclass(frozen=True)
class _Tree:
    features: tuple[int, ...]   # feature index per depth level
    borders: tuple[float, ...]  # split border per depth level
    values: tuple[float, ...]   # leaf values, flattened [leaf][class]


class CatBoostRuntime:
    def __init__(self, artifact: Mapping[str, Any]):
        if artifact.get("format") != "catboost-oblivious-v1":
            raise ValueError(f"unsupported model artifact format {artifact.get('format')!r}")
        self.artifact = artifact
        self.model_version: str = artifact["model_version"]
        self.features: list[str] = list(artifact["features"])
        self.classes: list[int] = [int(c) for c in artifact["classes"]]
        self.n_dims = len(self.classes)
        self.scale: float = float(artifact["scale"])
        self.bias: list[float] = [float(b) for b in artifact["bias"]]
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
        """Probabilities over all five classes, as CatBoost's predict_proba would give."""
        return self._expand(_softmax(self.raw_scores(row)))

    # -- served decision rule -------------------------------------------------
    def predict_proba(self, row: Sequence[Optional[float]]) -> list[float]:
        """Served probabilities over the five classes (see the module docstring)."""
        if self.blend_weight is not None:
            p = self.predict_proba_raw(row)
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

    def vector(self, features: Mapping[str, Optional[float]]) -> list[Optional[float]]:
        missing = [f for f in self.features if f not in features]
        if missing:
            raise ValueError(f"missing features: {missing}")
        return [None if features[f] is None else float(features[f]) for f in self.features]

    def predict(self, features: Mapping[str, Optional[float]]) -> dict[str, Any]:
        proba = self.predict_proba(self.vector(features))
        k = max(range(len(proba)), key=proba.__getitem__)
        return {
            "predicted_class": k,
            "class_name": CLASS_NAMES[k],
            "confidence": proba[k],
            "probabilities": dict(zip(CLASS_NAMES, proba)),
        }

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
