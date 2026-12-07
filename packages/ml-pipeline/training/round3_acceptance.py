# packages/ml-pipeline/training/round3_acceptance.py
"""Round 3: a pre-registered, significance-based acceptance test for 68dfa6d4.

Why this exists. Candidate drought-catboost-v2-68dfa6d4 beat the served
a4bf76ca on the 2025-09-24..2026-09-23 holdout on macro F1 (paired 95% CI
+0.016..+0.063) and doubled Severe precision (0.50 vs 0.25), but failed the
round-1 rule "Normal precision >= a4bf76ca" on 41 Normal days (1 correct call
against 10). That rule compared two near-zero precisions on a class with too
little support to tell them apart. Rewriting it after seeing the result would
make the test meaningless, so this module fixes a better rule NOW, before any
new labelled data exists, and applies it once to the next untouched year.

    python -m training.round3_acceptance freeze      # once: writes the preregistration
    python -m training.round3_acceptance evaluate    # once, after the window is labelled

`freeze` records the rule and the SHA-256 of both artifacts. `evaluate`
refuses to run if either artifact changed, if the window is not completely
labelled, or if the window was already read. A pass is a recommendation, not
a promotion: switching the served model stays a separate, approved step.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Optional

import numpy as np

HERE = Path(__file__).resolve().parent.parent
OUT_DIR = HERE / "results" / "investigation_2026_12" / "round3"
PREREG = OUT_DIR / "preregistration.json"
RESULT = OUT_DIR / "acceptance.json"

REFERENCE = ("a4bf76ca", HERE.parent / "backend" / "app" / "services" / "ml" / "artifacts" / "drought_catboost_v2.json")
CANDIDATE = ("68dfa6d4", HERE / "results" / "investigation_2026_12" / "candidate_artifact.json")

#: The next untouched year: the day after the holdout read on 2026-12-04 ends,
#: through the split's yearly boundary. Labels need data to WINDOW_END + 7 days.
WINDOW_START = date(2026, 9, 24)
WINDOW_END = date(2027, 9, 23)
HORIZON_DAYS = 7

CLASS_NAMES = ["Normal", "Watch", "Moderate", "Severe", "Extreme"]
K = len(CLASS_NAMES)

RULE = {
    "window": {"start": WINDOW_START.isoformat(), "end": WINDOW_END.isoformat(),
               "horizon_days": HORIZON_DAYS,
               "min_coverage": 0.95,
               "note": "read once, only when every day of the window is labelled for >= 95% of districts"},
    "bootstrap": {"reps": 2000, "seed": 20261207, "block": "ISO week", "paired": True,
                  "interval": "percentile 95%"},
    "primary": {"metric": "macro F1 over the classes with >= min_actual_days actual days in the whole window "
                          "(class set fixed once from the full window, then used in every bootstrap draw)",
                "test": "superiority: lower 95% bound of (candidate - reference) > 0",
                "why": "a class with a few dozen days, bunched in a few weeks, otherwise carries a quarter of "
                       "the macro average and appears or vanishes between draws; macro F1 over all present "
                       "classes is still reported, not gating"},
    "beats_no_change": {"metric": "macro F1, same class set as primary",
                        "test": "lower 95% bound of (candidate - no change) > 0"},
    "per_class_non_inferiority": {
        "Normal": {"metric": "precision", "margin": 0.05},
        "Watch": {"metric": "f1", "margin": 0.02},
        "Moderate": {"metric": "f1", "margin": 0.02},
        "Severe": {"metric": "precision", "margin": 0.05},
        "test": "lower 95% bound of (candidate - reference) > -margin",
        "assessable_only_if": {"min_actual_days": 200, "min_calls_each_model": 30,
                               "note": "precision checks need both; F1 checks need min_actual_days only. "
                                       "A class below support is reported as not assessable and does not block."},
    },
    "calibration": {"metric": "top-label ECE, 15 bins", "test": "candidate <= reference + 0.02"},
    "decision": "accept only if primary, beats_no_change, calibration and every assessable "
                "per-class check pass; otherwise the served model stays",
    "on_accept": "recommendation only: promotion of 68dfa6d4 needs explicit approval and the normal "
                 "registry/promotion path; nothing is switched by this script",
}


# ---------------------------------------------------------------------------
# Pure decision logic (numpy only, unit-tested)
# ---------------------------------------------------------------------------


def _confusion(y: np.ndarray, p: np.ndarray) -> np.ndarray:
    return np.bincount(y * K + p, minlength=K * K).reshape(K, K).astype(float)


def _stats(cm: np.ndarray, scored: Optional[np.ndarray] = None) -> dict:
    tp = np.diag(cm)
    actual = cm.sum(1)
    called = cm.sum(0)
    prec = np.divide(tp, called, out=np.zeros(K), where=called > 0)
    rec = np.divide(tp, actual, out=np.zeros(K), where=actual > 0)
    f1 = np.divide(2 * prec * rec, prec + rec, out=np.zeros(K), where=(prec + rec) > 0)
    present = actual > 0
    keep = present if scored is None else scored
    return {"precision": prec, "f1": f1, "macro_f1": float(f1[keep].mean()) if keep.any() else 0.0,
            "macro_f1_all_present": float(f1[present].mean()) if present.any() else 0.0,
            "actual": actual, "called": called}


def _ci(values) -> list[float]:
    v = np.asarray(values)
    return [round(float(np.percentile(v, 2.5)), 4), round(float(np.percentile(v, 97.5)), 4)]


def decide(y: np.ndarray, preds: dict[str, np.ndarray], weeks: np.ndarray, ece: dict[str, float],
           rule: dict = RULE, ref: str = "reference", cand: str = "candidate", base: str = "no_change") -> dict:
    """Apply the frozen rule. `preds` holds class indices for ref, cand and base."""
    y = np.asarray(y, dtype=int)
    preds = {k: np.asarray(v, dtype=int) for k, v in preds.items()}
    bs = rule["bootstrap"]
    rng = np.random.default_rng(bs["seed"])
    uniq = np.unique(weeks)
    index = [np.flatnonzero(weeks == w) for w in uniq]

    pcr = rule["per_class_non_inferiority"]
    need = pcr["assessable_only_if"]
    scored = np.bincount(y, minlength=K) >= need["min_actual_days"]
    full = {k: _stats(_confusion(y, p), scored) for k, p in preds.items()}
    classes = [c for c in CLASS_NAMES if c in pcr]
    draws = {"macro_vs_ref": [], "macro_vs_base": [], **{c: [] for c in classes}}
    for _ in range(bs["reps"]):
        pick = np.concatenate([index[i] for i in rng.integers(0, len(uniq), len(uniq))])
        s = {k: _stats(_confusion(y[pick], p[pick]), scored) for k, p in preds.items()}
        draws["macro_vs_ref"].append(s[cand]["macro_f1"] - s[ref]["macro_f1"])
        draws["macro_vs_base"].append(s[cand]["macro_f1"] - s[base]["macro_f1"])
        for c in classes:
            i, m = CLASS_NAMES.index(c), pcr[c]["metric"]
            draws[c].append(s[cand][m][i] - s[ref][m][i])

    checks = []
    lo = _ci(draws["macro_vs_ref"])
    checks.append({"check": "primary: macro F1 superiority", "estimate": round(full[cand]["macro_f1"] - full[ref]["macro_f1"], 4),
                   "ci95": lo, "met": lo[0] > 0})
    lo = _ci(draws["macro_vs_base"])
    checks.append({"check": "beats no change (macro F1)", "estimate": round(full[cand]["macro_f1"] - full[base]["macro_f1"], 4),
                   "ci95": lo, "met": lo[0] > 0})
    for c in classes:
        i, m, margin = CLASS_NAMES.index(c), pcr[c]["metric"], pcr[c]["margin"]
        actual = int(full[ref]["actual"][i])
        calls = {k: int(full[k]["called"][i]) for k in (ref, cand)}
        assessable = actual >= need["min_actual_days"] and (
            m != "precision" or min(calls.values()) >= need["min_calls_each_model"])
        ci = _ci(draws[c])
        checks.append({"check": f"{c} {m} non-inferior (margin {margin})",
                       "estimate": round(float(full[cand][m][i] - full[ref][m][i]), 4), "ci95": ci,
                       "actual_days": actual, "calls": calls, "assessable": assessable,
                       "met": (ci[0] > -margin) if assessable else None})
    cal_limit = ece[ref] + 0.02
    checks.append({"check": "calibration (ECE)", "estimate": round(ece[cand], 4), "limit": round(cal_limit, 4),
                   "met": ece[cand] <= cal_limit})

    accepted = all(ch["met"] for ch in checks if ch["met"] is not None)
    return {"accepted": accepted, "checks": checks,
            "macro_f1_classes": [CLASS_NAMES[i] for i in np.flatnonzero(scored)],
            "summary": {k: {"macro_f1": round(v["macro_f1"], 4),
                            "macro_f1_all_present": round(v["macro_f1_all_present"], 4),
                            "precision": dict(zip(CLASS_NAMES, np.round(v["precision"], 4).tolist())),
                            "f1": dict(zip(CLASS_NAMES, np.round(v["f1"], 4).tolist()))} for k, v in full.items()},
            "blocks": int(len(uniq))}


def window_ready(dates: np.ndarray, regions: np.ndarray, n_regions: int, rule: dict = RULE) -> tuple[bool, str]:
    """Whether every day of the window is labelled for enough districts."""
    w = rule["window"]
    start, end = np.datetime64(w["start"]), np.datetime64(w["end"])
    d = np.asarray(dates, dtype="datetime64[D]")
    inside = (d >= start) & (d <= end)
    if not inside.any():
        return False, "no labelled rows in the window yet"
    days = int((end - start) / np.timedelta64(1, "D")) + 1
    per_day = {}
    for day, reg in zip(d[inside], np.asarray(regions)[inside]):
        per_day.setdefault(day, set()).add(reg)
    short = [day for day in np.arange(start, end + np.timedelta64(1, "D")) if len(per_day.get(day, ())) < w["min_coverage"] * n_regions]
    if short:
        return False, (f"{len(short)} of {days} days below {w['min_coverage']:.0%} district coverage "
                       f"(first {short[0]}, last labelled {d[inside].max()})")
    return True, f"all {days} days labelled"


def sha256(path: Path) -> str:
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def freeze(prereg: Path = PREREG, ref=REFERENCE, cand=CANDIDATE) -> dict:
    if prereg.exists():
        raise SystemExit(f"{prereg} already exists: the rule is frozen and is not rewritten")
    doc = {"written_at": datetime.now(timezone.utc).isoformat(), "rule": RULE,
           "reference": {"name": ref[0], "path": str(ref[1].relative_to(HERE.parent)), "sha256": sha256(ref[1])},
           "candidate": {"name": cand[0], "path": str(cand[1].relative_to(HERE.parent)), "sha256": sha256(cand[1])},
           "context": "round 1 holdout 2025-09-24..2026-09-23 read on 2026-12-04 (results/investigation_2026_12/"
                      "final_holdout.json); this window starts the day after it and no row of it existed when "
                      "the rule was written (CHIRPS ended 2026-09-30)"}
    prereg.parent.mkdir(parents=True, exist_ok=True)
    prereg.write_text(json.dumps(doc, indent=1))
    return doc


def check_frozen(prereg: Path = PREREG, result: Path = RESULT) -> dict:
    """The preregistration, after confirming nothing it names has changed."""
    if not prereg.exists():
        raise SystemExit("no preregistration: run `freeze` first")
    if result.exists():
        raise SystemExit(f"{result} exists: the window was already read once and is not read again")
    doc = json.loads(prereg.read_text())
    if doc["rule"] != RULE:
        raise SystemExit("the rule in this module differs from the frozen one: the frozen rule is binding")
    for role in ("reference", "candidate"):
        path = HERE.parent / doc[role]["path"]
        if sha256(path) != doc[role]["sha256"]:
            raise SystemExit(f"{role} artifact {path} changed since the rule was frozen")
    return doc


# ---------------------------------------------------------------------------
# Evaluation (needs the ML stack and the database)
# ---------------------------------------------------------------------------


def evaluate_window(cache: Optional[Path]) -> dict:
    import pandas as pd

    from preprocess import fit_state as fs
    from preprocess.config import TARGET_COLUMN
    from training import evaluate
    from training.final_holdout import persistence_proba, served_proba
    from training.retrain import labelled_frame, load_all_observations

    doc = check_frozen()
    ref = json.loads((HERE.parent / doc["reference"]["path"]).read_text())
    cand = json.loads((HERE.parent / doc["candidate"]["path"]).read_text())
    if cache and cache.exists():
        frame, info = pd.read_parquet(cache), {"source": f"cache {cache.name}"}
    else:
        obs, info = load_all_observations("db", Path("unused"), "archive")
        frame = labelled_frame(obs, fs.config_from_state(ref["fit_state"]))
    frame["observation_date"] = pd.to_datetime(frame["observation_date"])
    frame = frame[frame[TARGET_COLUMN].notna()]
    ready, why = window_ready(frame["observation_date"].to_numpy(), frame["region_id"].astype(str).to_numpy(),
                              frame["region_id"].nunique())
    if not ready:
        raise SystemExit(f"window not ready, nothing read: {why}")

    part = frame[(frame["observation_date"] >= pd.Timestamp(WINDOW_START))
                 & (frame["observation_date"] <= pd.Timestamp(WINDOW_END))]
    y = part[TARGET_COLUMN].to_numpy().astype(int)
    fallback = int(np.bincount(frame.loc[frame["observation_date"] < pd.Timestamp(WINDOW_START),
                                         TARGET_COLUMN].to_numpy().astype(int)).argmax())
    probas = {"reference": served_proba(ref, part), "candidate": served_proba(cand, part),
              "no_change": persistence_proba(part, fallback)}
    preds = {k: p.argmax(1) for k, p in probas.items()}
    ece = {k: float(evaluate.expected_calibration_error(y, probas[k], bins=15)) for k in ("reference", "candidate")}
    out = decide(y, preds, part["observation_date"].dt.strftime("%G-%V").to_numpy(), ece)
    out.update({"evaluated_at": datetime.now(timezone.utc).isoformat(), "rows": int(len(part)), "data": info,
                "coverage": why, "reference": doc["reference"], "candidate": doc["candidate"]})
    RESULT.write_text(json.dumps(out, indent=1, default=str))
    return out


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("freeze")
    sub.add_parser("status")
    ev = sub.add_parser("evaluate")
    ev.add_argument("--cache", type=Path)
    args = ap.parse_args(argv)
    if args.cmd == "freeze":
        doc = freeze()
        print(f"frozen {PREREG}\n  reference {doc['reference']['sha256'][:16]}  candidate {doc['candidate']['sha256'][:16]}")
    elif args.cmd == "status":
        check_frozen()
        print(f"frozen and unchanged; window {WINDOW_START}..{WINDOW_END} not yet read "
              f"(earliest: once labels to {WINDOW_END} exist, i.e. data to {WINDOW_END.replace(day=30)})")
    else:
        out = evaluate_window(args.cache)
        print("ACCEPTED (recommendation; promotion needs approval)" if out["accepted"] else "NOT ACCEPTED: served model stays")
        for ch in out["checks"]:
            print(f"  {'PASS' if ch['met'] else ('n/a ' if ch['met'] is None else 'FAIL')}  {ch['check']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
