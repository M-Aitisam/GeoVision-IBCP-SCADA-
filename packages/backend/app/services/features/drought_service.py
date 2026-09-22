# packages/backend/app/services/features/drought_service.py
"""Module 9.2 — composite Drought Score arithmetic.

Pure functions only: no database, no I/O, no hidden state. The job in
`drought_job.py` fetches inputs and persists results; everything numeric lives
here so it can be tested exhaustively and read in one place.

    Drought Score = 0.4 × NDVI_scaled + 0.4 × SPI_scaled + 0.2 × LST_scaled

Every component is scaled to 0–100 where **higher means wetter / healthier**,
so a LOW drought score means SEVERE drought. That is why the LST anomaly is
reverse-scaled: a hotter-than-normal surface is a drought signal.

Missing input is never replaced. A scaling function given None returns None,
and the composite refuses to compute with a missing component.
"""
from __future__ import annotations

import math
from statistics import NormalDist
from typing import Optional, Sequence

from app.core.config import settings

# Weights from the project proposal (BO-2 / §9.2). Not configurable on
# purpose: changing them changes what the score means.
WEIGHT_NDVI = 0.4
WEIGHT_SPI = 0.4
WEIGHT_LST = 0.2

# Theoretical NDVI range and the operational SPI range.
NDVI_MIN, NDVI_MAX = -1.0, 1.0
SPI_MIN, SPI_MAX = -3.0, 3.0

SCORE_MIN, SCORE_MAX = 0, 100

SEVERITY_NORMAL = "Normal"
SEVERITY_WATCH = "Watch"
SEVERITY_MODERATE = "Moderate"
SEVERITY_SEVERE = "Severe"
SEVERITY_EXTREME = "Extreme"
SEVERITIES: tuple[str, ...] = (
    SEVERITY_NORMAL,
    SEVERITY_WATCH,
    SEVERITY_MODERATE,
    SEVERITY_SEVERE,
    SEVERITY_EXTREME,
)

# Lower bound (inclusive) of each tier, checked top-down.
_SEVERITY_FLOORS: tuple[tuple[int, str], ...] = (
    (80, SEVERITY_NORMAL),
    (60, SEVERITY_WATCH),
    (40, SEVERITY_MODERATE),
    (20, SEVERITY_SEVERE),
    (0, SEVERITY_EXTREME),
)

# SPI gamma fit needs a handful of non-zero reference totals; with fewer, the
# shape parameter is not identifiable and the "SPI" would be noise.
SPI_MIN_NONZERO_YEARS = 3
# Keeps Φ⁻¹ finite. ±4.75σ is far outside the ±3 scaling range anyway.
_SPI_PROB_EPS = 1e-6


def _number(value: object, name: str) -> float:
    """Validate a numeric input without coercing it.

    Strings are rejected rather than parsed: a value that arrives as "0.4" has
    come through the wrong path, and silently accepting it hides that.
    """
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise TypeError(f"{name} must be a real number, got {type(value).__name__}")
    number = float(value)
    if not math.isfinite(number):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return number


def _clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def _regularized_gamma_p(a: float, x: float) -> float:
    """Regularised lower incomplete gamma P(a, x): the gamma CDF with unit scale.

    Series expansion below a+1, Lentz continued fraction above it (Numerical
    Recipes §6.2). Implemented here rather than adding scipy as a dependency
    for one function.
    """
    if x <= 0.0:
        return 0.0
    log_prefactor = -x + a * math.log(x) - math.lgamma(a)
    if x < a + 1.0:
        term = total = 1.0 / a
        ap = a
        for _ in range(1000):
            ap += 1.0
            term *= x / ap
            total += term
            if abs(term) < abs(total) * 1e-15:
                break
        return min(1.0, total * math.exp(log_prefactor))

    tiny = 1e-300
    b = x + 1.0 - a
    c = 1.0 / tiny
    d = 1.0 / b
    h = d
    for i in range(1, 1000):
        an = -i * (i - a)
        b += 2.0
        d = an * d + b
        d = d if abs(d) > tiny else tiny
        c = b + an / c
        c = c if abs(c) > tiny else tiny
        d = 1.0 / d
        delta = d * c
        h *= delta
        if abs(delta - 1.0) < 1e-15:
            break
    return max(0.0, 1.0 - math.exp(log_prefactor) * h)


class DroughtService:
    """Scaling, weighting, classification and single-step hysteresis."""

    # ------------------------------------------------------------------
    # Component scaling — each returns 0..100, or None for missing input.
    # ------------------------------------------------------------------

    @staticmethod
    def compute_scaled_ndvi(ndvi: Optional[float]) -> Optional[float]:
        """Scale NDVI from [-1, 1] to [0, 100]: ((ndvi + 1) / 2) × 100, clamped.

        -1 → 0, 0 → 50, +1 → 100. None → None. Raises TypeError for a
        non-numeric value and ValueError for NaN or infinity.
        """
        if ndvi is None:
            return None
        value = _number(ndvi, "ndvi")
        return _clamp(((value - NDVI_MIN) / (NDVI_MAX - NDVI_MIN)) * 100.0, 0.0, 100.0)

    @staticmethod
    def compute_scaled_spi(spi: Optional[float]) -> Optional[float]:
        """Scale SPI from [-3, 3] to [0, 100]: ((spi + 3) / 6) × 100, clamped.

        Negative SPI (drier than normal) gives a lower scaled value, so it
        pulls the drought score down. -3 → 0, 0 → 50, +3 → 100. None → None.
        """
        if spi is None:
            return None
        value = _number(spi, "spi")
        return _clamp(((value - SPI_MIN) / (SPI_MAX - SPI_MIN)) * 100.0, 0.0, 100.0)

    @staticmethod
    def compute_scaled_lst(
        lst_anomaly: Optional[float],
        *,
        anomaly_min: Optional[float] = None,
        anomaly_max: Optional[float] = None,
    ) -> Optional[float]:
        """Reverse-scale an LST anomaly (°C) to [0, 100], clamped.

        ((max − anomaly) / (max − min)) × 100. Hotter than normal gives a
        lower value. The bounds default to settings.DROUGHT_LST_ANOMALY_MIN_C /
        _MAX_C (−5 / +5 °C), so with defaults: −5 → 100, 0 → 50, +5 → 0.
        None → None.
        """
        if lst_anomaly is None:
            return None
        value = _number(lst_anomaly, "lst_anomaly")
        low = settings.DROUGHT_LST_ANOMALY_MIN_C if anomaly_min is None else anomaly_min
        high = settings.DROUGHT_LST_ANOMALY_MAX_C if anomaly_max is None else anomaly_max
        if not high > low:
            raise ValueError("LST anomaly bounds must satisfy min < max")
        return _clamp(((high - value) / (high - low)) * 100.0, 0.0, 100.0)

    # ------------------------------------------------------------------
    # Composite
    # ------------------------------------------------------------------

    @staticmethod
    def compute_drought_score(
        ndvi: Optional[float], spi: Optional[float], lst_anomaly: Optional[float]
    ) -> int:
        """0.4 × NDVI_scaled + 0.4 × SPI_scaled + 0.2 × LST_scaled, clamped
        to 0–100 and rounded to the nearest integer.

        Takes RAW inputs (NDVI, SPI, LST anomaly °C) and scales them itself.
        Raises ValueError if any component is missing: re-weighting the other
        two, or substituting a neutral value, would publish a score that means
        something different from every other score in the table.
        """
        ndvi_scaled = DroughtService.compute_scaled_ndvi(ndvi)
        spi_scaled = DroughtService.compute_scaled_spi(spi)
        lst_scaled = DroughtService.compute_scaled_lst(lst_anomaly)
        missing = [
            name
            for name, v in (("ndvi", ndvi_scaled), ("spi", spi_scaled), ("lst_anomaly", lst_scaled))
            if v is None
        ]
        if missing:
            raise ValueError(f"cannot compute drought score; missing {', '.join(missing)}")
        return DroughtService.combine_scaled(ndvi_scaled, spi_scaled, lst_scaled)

    @staticmethod
    def combine_scaled(ndvi_scaled: float, spi_scaled: float, lst_scaled: float) -> int:
        """Apply the 40/40/20 weighting to already-scaled components."""
        raw = (
            WEIGHT_NDVI * _number(ndvi_scaled, "ndvi_scaled")
            + WEIGHT_SPI * _number(spi_scaled, "spi_scaled")
            + WEIGHT_LST * _number(lst_scaled, "lst_scaled")
        )
        return int(round(_clamp(raw, SCORE_MIN, SCORE_MAX)))

    # ------------------------------------------------------------------
    # Severity
    # ------------------------------------------------------------------

    @staticmethod
    def classify_severity(score: float) -> str:
        """Map a 0–100 score to its tier.

        80–100 Normal · 60–79 Watch · 40–59 Moderate · 20–39 Severe · 0–19 Extreme.
        Each lower bound is inclusive. Raises ValueError outside 0–100.
        """
        value = _number(score, "score")
        if not SCORE_MIN <= value <= SCORE_MAX:
            raise ValueError(f"score must be within 0–100, got {score!r}")
        for floor, label in _SEVERITY_FLOORS:
            if value >= floor:
                return label
        return SEVERITY_EXTREME  # unreachable: floor 0 matches everything left

    @staticmethod
    def apply_hysteresis(previous_severity: Optional[str], new_severity: str) -> str:
        """Single-step safety helper: never change tier on one reading alone.

        - no previous severity   → the new severity
        - same as previous       → unchanged
        - different from previous → keep the previous severity

        This alone cannot enforce "two consecutive weeks", because it has no
        memory. The two-week confirmation lives in drought_job.resolve_severity,
        which reads the stored history and calls this only when a change is
        NOT confirmed.
        """
        if new_severity not in SEVERITIES:
            raise ValueError(f"unknown severity {new_severity!r}")
        if previous_severity is None:
            return new_severity
        if previous_severity not in SEVERITIES:
            raise ValueError(f"unknown severity {previous_severity!r}")
        return new_severity if new_severity == previous_severity else previous_severity

    # ------------------------------------------------------------------
    # SPI
    # ------------------------------------------------------------------

    @staticmethod
    def compute_spi(
        current_total: float,
        reference_totals: Sequence[float],
        *,
        min_years: Optional[int] = None,
    ) -> Optional[float]:
        """Standardized Precipitation Index for one accumulation window.

        `current_total` is this window's accumulated rainfall (mm) and
        `reference_totals` the same calendar window's total in each prior
        year. Method (McKee et al. 1993):

          1. Fit a gamma distribution to the non-zero reference totals by
             Thom's (1958) maximum-likelihood approximation.
          2. Mix in the probability of zero rainfall, q = n_zero / n.
             H(x) = q + (1 − q)·G(x).
          3. SPI = Φ⁻¹(H(x)).

        For a zero current total, H uses the centre-of-mass estimate
        (n_zero + 1) / (2(n + 1)) (Stagge et al. 2015). Without it, a
        district with zero rain every year would score SPI ≫ 0 in its dry
        season.

        Returns None, never a guess, when the record is shorter than
        `min_years` (default settings.DROUGHT_SPI_MIN_YEARS), when fewer than
        three reference years had rain, or when the non-zero totals are
        identical, since none of these supports a gamma fit.
        """
        current = _number(current_total, "current_total")
        if current < 0:
            raise ValueError("current_total must be non-negative")
        totals = [_number(v, "reference_total") for v in reference_totals]
        if any(v < 0 for v in totals):
            raise ValueError("reference totals must be non-negative")

        required = settings.DROUGHT_SPI_MIN_YEARS if min_years is None else min_years
        n = len(totals)
        if n < required:
            return None

        nonzero = [v for v in totals if v > 0]
        n_zero = n - len(nonzero)
        if len(nonzero) < SPI_MIN_NONZERO_YEARS:
            return None

        mean = sum(nonzero) / len(nonzero)
        a_stat = math.log(mean) - sum(math.log(v) for v in nonzero) / len(nonzero)
        if a_stat <= 1e-12:
            return None
        alpha = (1.0 + math.sqrt(1.0 + 4.0 * a_stat / 3.0)) / (4.0 * a_stat)
        beta = mean / alpha

        if current == 0.0:
            probability = (n_zero + 1) / (2.0 * (n + 1))
        else:
            q = n_zero / n
            probability = q + (1.0 - q) * _regularized_gamma_p(alpha, current / beta)

        probability = _clamp(probability, _SPI_PROB_EPS, 1.0 - _SPI_PROB_EPS)
        return NormalDist().inv_cdf(probability)
