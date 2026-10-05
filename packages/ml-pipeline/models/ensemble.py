# packages/ml-pipeline/models/ensemble.py
"""Soft-voting ensemble: a weighted average of each model's class probabilities.

All three models are scored on the same rows in the same order (see
preprocess/sequence.py), so their saved probability arrays line up and can
be averaged directly. Weights are chosen on validation, never on test.
"""
from __future__ import annotations

import itertools

import numpy as np
from sklearn.metrics import f1_score


def average(probas: list[np.ndarray], weights: list[float] | None = None) -> np.ndarray:
    weights = np.ones(len(probas)) if weights is None else np.asarray(weights, dtype=float)
    stacked = np.stack(probas)
    return np.tensordot(weights / weights.sum(), stacked, axes=1)


def fit_weights(val_probas: list[np.ndarray], y_val: np.ndarray, step: float = 0.1) -> list[float]:
    """Grid search over weights that sum to 1, maximising validation macro F1."""
    labels = np.unique(y_val)
    grid = np.round(np.arange(0, 1 + 1e-9, step), 3)
    best, best_f1 = [1.0 / len(val_probas)] * len(val_probas), -1.0
    for combo in itertools.product(grid, repeat=len(val_probas)):
        if abs(sum(combo) - 1.0) > 1e-6:
            continue
        pred = average(val_probas, list(combo)).argmax(axis=1)
        f1 = f1_score(y_val, pred, labels=labels, average="macro", zero_division=0)
        if f1 > best_f1:
            best, best_f1 = list(combo), f1
    return best


class SoftmaxStacker:
    """Stacking meta-learner: class-balanced multinomial logistic regression.

    Input features are the members' log-probabilities. Written in NumPy/SciPy
    (L-BFGS) because this machine's application-control policy blocks
    scikit-learn's compiled liblinear/libsvm modules, which
    sklearn.linear_model.LogisticRegression imports.
    """

    def __init__(self, l2: float = 1.0, max_iter: int = 500):
        self.l2, self.max_iter = l2, max_iter

    def fit(self, X: np.ndarray, y: np.ndarray) -> "SoftmaxStacker":
        from scipy.optimize import minimize

        self.classes_ = np.unique(y)
        idx = np.searchsorted(self.classes_, y)
        n, d = X.shape
        k = len(self.classes_)
        self.mean_, self.std_ = X.mean(0), X.std(0) + 1e-9
        Z = np.hstack([(X - self.mean_) / self.std_, np.ones((n, 1))])
        counts = np.bincount(idx, minlength=k)
        w = (n / (k * counts))[idx]  # balanced class weights
        Y = np.eye(k)[idx]

        def loss(theta):
            W = theta.reshape(d + 1, k)
            logits = Z @ W
            logits -= logits.max(1, keepdims=True)
            logp = logits - np.log(np.exp(logits).sum(1, keepdims=True))
            reg = 0.5 * self.l2 * np.sum(W[:-1] ** 2) / n
            value = -np.sum(w * np.sum(Y * logp, 1)) / n + reg
            grad = Z.T @ ((np.exp(logp) - Y) * w[:, None]) / n
            grad[:-1] += self.l2 * W[:-1] / n
            return value, grad.ravel()

        res = minimize(loss, np.zeros((d + 1) * k), jac=True, method="L-BFGS-B",
                       options={"maxiter": self.max_iter})
        self.coef_ = res.x.reshape(d + 1, k)
        return self

    def predict_proba(self, X: np.ndarray) -> np.ndarray:
        Z = np.hstack([(X - self.mean_) / self.std_, np.ones((len(X), 1))])
        logits = Z @ self.coef_
        logits -= logits.max(1, keepdims=True)
        p = np.exp(logits)
        return p / p.sum(1, keepdims=True)
