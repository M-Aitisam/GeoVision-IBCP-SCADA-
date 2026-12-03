# packages/backend/app/intelligence/building_damage.py
"""Module 9.5 — building-level damage from pre/post-flood Sentinel-1 SAR.

Pure rules over numbers: no Earth Engine, no database. Earth Engine supplies,
per building footprint, the mean pre-flood and post-flood VV backscatter and
how many 10 m pixels the footprint covered; this module turns those into a
classification and the aggregates every consumer reads.

The calculation (for the viva)
------------------------------
Backscatter is reported in decibels, which is a logarithmic scale, so a
"percentage change" of dB values is meaningless (−10 dB to −5 dB is not a 50%
change of anything physical). The change is therefore computed on LINEAR
intensity (σ⁰), the power the radar actually received:

    σ⁰_pre  = 10^(VV_pre_dB  / 10)        mean over the footprint, pre-flood
    σ⁰_post = 10^(VV_post_dB / 10)        mean over the footprint, post-flood

    change % = |σ⁰_post − σ⁰_pre| / σ⁰_pre × 100

The ABSOLUTE value is deliberate, as in the area-level engine (damage.py):
damage moves backscatter both ways — a collapsed building scatters diffusely
and can brighten, while losing the wall–ground double bounce of a standing
building darkens it. In dB terms a 50% change is about +1.8 dB or −3.0 dB, and
a 25% change about +1.0 dB or −1.2 dB.

Classification (project scope, configurable in BuildingDamageParameters):

    change > 50 %            DESTROYED
    25 % ≤ change ≤ 50 %     PARTIAL
    change < 25 %            SAFE

Two safeguards (bd2), both found on a real run
----------------------------------------------
The first real assessment (a 4.4 km² paddy-area inundation, 304 footprints)
labelled 70% of buildings damaged. 61 of its 68 "destroyed" buildings had got
BRIGHTER by about 2 dB, on footprints of about 7 pixels. Neither is evidence
of destruction:

* **Speckle.** A few-pixel footprint's mean σ⁰ varies by tens of percent
  between composites with nothing changing. The run therefore also measures
  CONTROL buildings in a ring just outside the flood area (same scenes,
  same dates, not flooded). The 95th percentile of their change is the noise
  floor. A flooded building whose change does not exceed it is SAFE
  ("within the change unflooded buildings show") only when that floor is
  below the PARTIAL cut; otherwise the sensor cannot tell a damaged building
  from an intact one, and the verdict is INSUFFICIENT_DATA
  (`change_below_detection_limit`). On the first real run the floor was
  130%, so no building there can honestly be classified from Sentinel-1.
  Too few controls → no floor, which is recorded on the assessment.
* **Double bounce.** Water beside a standing wall forms a corner reflector
  and RAISES backscatter, and that is the most common change next to new
  flood water. A rise of at least the PARTIAL cut is therefore
  INSUFFICIENT_DATA (reason `brightened_flood_double_bounce`), never
  DESTROYED: a building cannot be reported destroyed merely for standing in
  or next to a flood.

The project's class cuts are unchanged; they now apply to darkening that
exceeds the control noise.

What is NOT classified, and why
-------------------------------
A building is INSUFFICIENT_DATA — never SAFE — when:

* its footprint covers fewer than `min_pixels` 10 m Sentinel-1 pixels. GRD
  speckle on one or two looks is about as large as the signal; a verdict on
  it would be noise wearing a label. Averaging over passes (pre and post are
  multi-pass composites) helps, but cannot turn one pixel into a measurement;
* either side has no valid backscatter (no pass, masked, non-finite);
* the post-flood footprint is still under water (VV below the open-water
  cut): standing water collapses backscatter whether or not the building
  survived, so damage cannot be judged until it recedes.

Aggregates
----------
    assessed   = DESTROYED + PARTIAL + SAFE          (INSUFFICIENT excluded)
    damage density (%) = (DESTROYED + PARTIAL) / assessed × 100
    destroyed share (%) = DESTROYED / assessed × 100
    partial share (%)   = PARTIAL / assessed × 100
    damage index (0–100) = (DESTROYED + 0.5 × PARTIAL) / assessed × 100

District figures are summed from building COUNTS, never averaged from
percentages. The damage index is the normalised indicator Module 9.6 reads;
the multi-hazard risk itself is computed there, not here.
"""
from __future__ import annotations

import math
from dataclasses import asdict, dataclass, field
from typing import Any, Iterable, Optional

from app.intelligence.flood import _registry_threshold

BUILDING_DAMAGE_VERSION = "bd2"

DESTROYED = "DESTROYED"
PARTIAL = "PARTIAL"
SAFE = "SAFE"
INSUFFICIENT_DATA = "INSUFFICIENT_DATA"

#: Assessable classes, worst first.
CLASSES: tuple[str, ...] = (DESTROYED, PARTIAL, SAFE)
#: Every value a building row can carry.
ALL_STATES: tuple[str, ...] = (*CLASSES, INSUFFICIENT_DATA)

# Reasons a building is not classified.
REASON_TOO_SMALL = "footprint_below_min_pixels"
REASON_NO_PRE = "no_pre_flood_backscatter"
REASON_NO_POST = "no_post_flood_backscatter"
REASON_STILL_FLOODED = "still_inundated_post_flood"
REASON_INVALID = "invalid_backscatter_value"
REASON_BRIGHTENED = "brightened_flood_double_bounce"
#: A SAFE verdict because the change is within control-building noise.
REASON_WITHIN_NOISE = "within_unflooded_control_noise"
#: Within noise, but the noise is larger than the PARTIAL cut, so a damaged
#: building could look the same: no verdict either way.
REASON_BELOW_DETECTION = "change_below_detection_limit"

#: Controls needed before a noise floor is trusted, and the quantile used.
MIN_CONTROL_BUILDINGS = 30
NOISE_QUANTILE = 0.95


@dataclass(frozen=True)
class BuildingDamageParameters:
    """Every threshold the module uses, in one place.

    The two class cuts are the project scope's. The rest are documented
    starting points, echoed into every assessment's `parameters` so any result
    can be traced to the settings that produced it.
    """

    destroyed_change_pct: float = 50.0
    partial_change_pct: float = 25.0
    #: Minimum 10 m pixels inside a footprint for a verdict (≈ 300 m² roof).
    min_pixels: int = 3
    #: Post-flood pixels with VV below this are water. Read from the registry's
    #: sentinel1 water_mask spec — the one place the documented −15 dB lives.
    water_threshold_db: float = field(default_factory=lambda: _registry_threshold())
    #: A footprint more than this fraction underwater post-flood is not judged.
    max_post_water_fraction: float = 0.5
    #: Days of Sentinel-1 composited on each side.
    pre_window_days: int = 30
    post_window_days: int = 24
    #: Footprints measured per district run. A larger area is assessed up to this
    #: cap and the run is marked "partial", stating how many were in the area.
    max_buildings: int = 5000
    #: Grow the flood extent by this many metres to catch buildings at its edge.
    analysis_buffer_m: float = 100.0

    def __post_init__(self) -> None:
        if not 0 < self.partial_change_pct < self.destroyed_change_pct:
            raise ValueError("need 0 < partial_change_pct < destroyed_change_pct")
        if self.min_pixels < 1 or self.max_buildings < 1:
            raise ValueError("min_pixels and max_buildings must be positive")


DEFAULT_PARAMETERS = BuildingDamageParameters()


def parameters_from_settings() -> BuildingDamageParameters:
    """The deployment's parameters: scope defaults, overridable from .env."""
    from app.core.config import settings

    return BuildingDamageParameters(
        destroyed_change_pct=settings.BUILDING_DAMAGE_DESTROYED_PCT,
        partial_change_pct=settings.BUILDING_DAMAGE_PARTIAL_PCT,
        max_buildings=settings.BUILDING_DAMAGE_MAX_BUILDINGS,
    )


def to_linear(db: float) -> float:
    """Decibels → linear intensity (σ⁰)."""
    return 10.0 ** (db / 10.0)


def backscatter_change_pct(pre_db: Optional[float], post_db: Optional[float]) -> Optional[float]:
    """|σ⁰_post − σ⁰_pre| / σ⁰_pre × 100 on linear intensity, or None if invalid."""
    if pre_db is None or post_db is None:
        return None
    if not (_finite(pre_db) and _finite(post_db)):
        return None
    pre = to_linear(pre_db)
    if pre <= 0:
        return None
    return abs(to_linear(post_db) - pre) / pre * 100.0


def signed_change_pct(pre_db: Optional[float], post_db: Optional[float]) -> Optional[float]:
    """(σ⁰_post − σ⁰_pre) / σ⁰_pre × 100: positive = brighter after the flood."""
    if pre_db is None or post_db is None or not (_finite(pre_db) and _finite(post_db)):
        return None
    pre = to_linear(pre_db)
    return (to_linear(post_db) - pre) / pre * 100.0 if pre > 0 else None


def noise_floor_pct(
    control_changes: Iterable[Optional[float]],
    *,
    quantile: float = NOISE_QUANTILE,
    min_controls: int = MIN_CONTROL_BUILDINGS,
) -> Optional[float]:
    """The `quantile` of |change| over unflooded control buildings, or None if too few."""
    values = sorted(abs(v) for v in control_changes if v is not None and _finite(v))
    if len(values) < min_controls:
        return None
    pos = quantile * (len(values) - 1)
    lo, hi = int(math.floor(pos)), int(math.ceil(pos))
    return round(values[lo] + (values[hi] - values[lo]) * (pos - lo), 2)


def classify(change_pct: float, params: BuildingDamageParameters = DEFAULT_PARAMETERS) -> str:
    """Project scope: > destroyed → DESTROYED; partial..destroyed → PARTIAL; else SAFE."""
    if change_pct > params.destroyed_change_pct:
        return DESTROYED
    if change_pct >= params.partial_change_pct:
        return PARTIAL
    return SAFE


def _finite(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


@dataclass
class BuildingResult:
    classification: str
    change_pct: Optional[float]
    reason: Optional[str] = None

    @property
    def assessed(self) -> bool:
        return self.classification in CLASSES


def assess_building(
    *,
    pre_db: Optional[float],
    post_db: Optional[float],
    pixel_count: Optional[int],
    post_water_fraction: Optional[float] = None,
    params: BuildingDamageParameters = DEFAULT_PARAMETERS,
    noise_floor: Optional[float] = None,
) -> BuildingResult:
    """One footprint's verdict. Missing or unjudgeable data is never SAFE.

    `noise_floor` is the control buildings' change quantile (noise_floor_pct);
    None when it could not be measured.
    """
    if not pixel_count or pixel_count < params.min_pixels:
        return BuildingResult(INSUFFICIENT_DATA, None, REASON_TOO_SMALL)
    if pre_db is None:
        return BuildingResult(INSUFFICIENT_DATA, None, REASON_NO_PRE)
    if post_db is None:
        return BuildingResult(INSUFFICIENT_DATA, None, REASON_NO_POST)
    if not (_finite(pre_db) and _finite(post_db)):
        return BuildingResult(INSUFFICIENT_DATA, None, REASON_INVALID)
    if post_water_fraction is not None and post_water_fraction > params.max_post_water_fraction:
        return BuildingResult(INSUFFICIENT_DATA, None, REASON_STILL_FLOODED)
    change = backscatter_change_pct(pre_db, post_db)
    signed = signed_change_pct(pre_db, post_db)
    if change is None or signed is None:
        return BuildingResult(INSUFFICIENT_DATA, None, REASON_INVALID)
    if noise_floor is not None and change <= noise_floor:
        if noise_floor >= params.partial_change_pct:
            return BuildingResult(INSUFFICIENT_DATA, round(change, 2), REASON_BELOW_DETECTION)
        return BuildingResult(SAFE, round(change, 2), REASON_WITHIN_NOISE)
    if signed >= params.partial_change_pct:
        return BuildingResult(INSUFFICIENT_DATA, round(change, 2), REASON_BRIGHTENED)
    return BuildingResult(classify(change, params), round(change, 2))


@dataclass
class DamageCounts:
    """Building counts and the indicators derived from them."""

    destroyed: int = 0
    partial: int = 0
    safe: int = 0
    insufficient: int = 0
    insufficient_reasons: dict[str, int] = field(default_factory=dict)

    @property
    def assessed(self) -> int:
        return self.destroyed + self.partial + self.safe

    @property
    def total(self) -> int:
        return self.assessed + self.insufficient

    def _pct(self, n: float) -> Optional[float]:
        return round(n / self.assessed * 100.0, 2) if self.assessed else None

    @property
    def damage_density(self) -> Optional[float]:
        """(DESTROYED + PARTIAL) / assessed × 100. None when nothing assessed."""
        return self._pct(self.destroyed + self.partial)

    @property
    def destroyed_share(self) -> Optional[float]:
        return self._pct(self.destroyed)

    @property
    def partial_share(self) -> Optional[float]:
        return self._pct(self.partial)

    @property
    def damage_index(self) -> Optional[float]:
        """(DESTROYED + 0.5 × PARTIAL) / assessed × 100 — the 9.6 indicator."""
        return self._pct(self.destroyed + 0.5 * self.partial)

    def add(self, classification: str, reason: Optional[str] = None, n: int = 1) -> None:
        if classification == DESTROYED:
            self.destroyed += n
        elif classification == PARTIAL:
            self.partial += n
        elif classification == SAFE:
            self.safe += n
        else:
            self.insufficient += n
            key = reason or "unspecified"
            self.insufficient_reasons[key] = self.insufficient_reasons.get(key, 0) + n

    def merge(self, other: "DamageCounts") -> "DamageCounts":
        merged = DamageCounts(
            self.destroyed + other.destroyed,
            self.partial + other.partial,
            self.safe + other.safe,
            self.insufficient + other.insufficient,
            dict(self.insufficient_reasons),
        )
        for k, v in other.insufficient_reasons.items():
            merged.insufficient_reasons[k] = merged.insufficient_reasons.get(k, 0) + v
        return merged

    def to_json(self) -> dict[str, Any]:
        return {
            "total_buildings": self.total,
            "assessed": self.assessed,
            "destroyed": self.destroyed,
            "partial": self.partial,
            "safe": self.safe,
            "insufficient_data": self.insufficient,
            "insufficient_reasons": dict(self.insufficient_reasons),
            "damage_density_pct": self.damage_density,
            "destroyed_share_pct": self.destroyed_share,
            "partial_share_pct": self.partial_share,
            "damage_index": self.damage_index,
        }


def count(results: Iterable[BuildingResult]) -> DamageCounts:
    counts = DamageCounts()
    for r in results:
        counts.add(r.classification, r.reason)
    return counts


def parameters_json(params: BuildingDamageParameters = DEFAULT_PARAMETERS) -> dict[str, Any]:
    return {**asdict(params), "version": BUILDING_DAMAGE_VERSION}
