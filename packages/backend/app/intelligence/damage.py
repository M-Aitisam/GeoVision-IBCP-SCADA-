# packages/backend/app/intelligence/damage.py
"""Module 5 — post-event building damage assessment from Sentinel-1 SAR.

**What this measures, stated plainly because the distinction decides whether
the output is science or decoration.**

This is an *area-level* damage index over built-up surface. It is not a
per-building classification, and nothing here ever reports a count of destroyed
buildings, because the data cannot support one:

* The project ingests Sentinel-1 **GRD** (amplitude). The established method
  for building damage is InSAR **coherence** change, which needs SLC products
  and an interferometric pair. Amplitude change alone is a weaker, noisier
  proxy.
* GRD is 10 m. A typical Pakistani house footprint is 10-15 m across, so one
  building is one to two looks. Speckle on a single look has a standard
  deviation comparable to the signal being measured, so a per-building verdict
  would be noise wearing a label.

Aggregated over the built-up surface of a district, those same looks average
into a usable statistic. That is what this produces.

**The method.**

    change_db     = post_event_vv_db - pre_event_vv_db
    damage_index  = 0-100, scaled from |change_db| between the significance
                    floor and the saturation ceiling
    damaged_area  = damage_index/100 x built_up_area_km2

The *absolute* value is deliberate. Damage moves backscatter in both
directions: a collapsed masonry building scatters diffusely and can brighten,
while loss of the double-bounce return from a standing wall-ground corner
darkens. Signing the change would cancel one against the other across a
district and report a heavily damaged area as untouched.

**The classification thresholds are applied to the index, not to buildings.**

    > 50   Destroyed-equivalent
    25-50  Partial damage
    < 25   Safe

Every payload says `"level": "area"` and names the limitation, so a reader
cannot mistake "45% of built-up area shows destroyed-equivalent change" for
"45% of buildings are destroyed".

Everything here is a documented rule over stored numbers. No model.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Optional

DAMAGE_VERSION = "dm1"

# --- classification vocabulary ---------------------------------------------
DESTROYED = "DESTROYED"
PARTIAL = "PARTIAL"
SAFE = "SAFE"
UNKNOWN = "UNKNOWN"

#: Ordered worst-first, so a consumer can render a legend without restating it.
DAMAGE_LEVELS: tuple[str, ...] = (DESTROYED, PARTIAL, SAFE)


@dataclass(frozen=True)
class DamageParameters:
    """Configurable assessment parameters.

    Stated as data so a deployment can tune them and tests can assert on them,
    rather than as magic numbers inside branches.

    None of these is taken from a published calibration for Pakistan. They are
    a documented starting point, echoed back in every payload under
    `parameters` so any number this module produces can be traced to the
    settings that produced it.
    """

    # |change| below this is within the speckle and incidence-angle noise of a
    # multi-looked GRD pair and is not treated as a damage signal at all.
    significant_change_db: float = 3.0

    # |change| at or above this maps to an index of 100. Chosen as roughly the
    # point where amplitude change over built-up surface is unambiguous.
    saturation_change_db: float = 8.0

    # Classification cuts on the 0-100 index, exactly as the brief specifies.
    destroyed_index: float = 50.0
    partial_index: float = 25.0

    # Below this built-up fraction a district is not assessed: a damage index
    # over a district that is 0.1% built-up describes almost nothing, and
    # dividing by it produces a large number from a tiny denominator.
    min_built_up_fraction: float = 0.005

    # Data quality below which an assessment is withheld rather than reported.
    min_data_quality: float = 35.0

    # Both scenes must exist. A "pre-event" composite assembled from a single
    # pass is not a baseline; require at least this many contributing scenes
    # on each side when the caller can tell us.
    min_scenes_per_side: int = 1


DEFAULT_PARAMETERS = DamageParameters()


@dataclass
class DamageAssessment:
    """One district's post-event damage state for one event."""

    region_id: str
    level: str
    damage_index: Optional[float]
    change_db: Optional[float]
    pre_event_vv_db: Optional[float]
    post_event_vv_db: Optional[float]
    built_up_area_km2: Optional[float]
    damaged_area_km2: Optional[float]
    destroyed_area_km2: Optional[float]
    partial_area_km2: Optional[float]
    safe_area_km2: Optional[float]
    damage_density: Optional[float]
    region_area_km2: Optional[float]
    pre_event_date: Optional[str]
    post_event_date: Optional[str]
    data_quality: Optional[float]
    status: str
    reason: str
    parameters: dict[str, Any] = field(default_factory=dict)
    version: str = DAMAGE_VERSION

    def to_json(self) -> dict[str, Any]:
        return {
            "region_id": self.region_id,
            "level": self.level,
            # The single most important field in this payload: it stops a
            # consumer reading the area figures as building counts.
            "unit_of_assessment": "area",
            "damage_index": self.damage_index,
            "change_db": self.change_db,
            "pre_event_vv_db": self.pre_event_vv_db,
            "post_event_vv_db": self.post_event_vv_db,
            "built_up_area_km2": self.built_up_area_km2,
            "damaged_area_km2": self.damaged_area_km2,
            "destroyed_equivalent_area_km2": self.destroyed_area_km2,
            "partial_damage_area_km2": self.partial_area_km2,
            "safe_area_km2": self.safe_area_km2,
            "damage_density": self.damage_density,
            "region_area_km2": self.region_area_km2,
            "pre_event_date": self.pre_event_date,
            "post_event_date": self.post_event_date,
            "data_quality": self.data_quality,
            "status": self.status,
            "reason": self.reason,
            "parameters": self.parameters,
            "calculation_version": self.version,
            "method": (
                "Sentinel-1 C-band VV amplitude change over built-up surface, "
                "absolute dB difference between a pre-event and a post-event "
                "composite, scaled to 0-100 between "
                f"{self.parameters.get('significant_change_db')} and "
                f"{self.parameters.get('saturation_change_db')} dB"
            ),
            # Named, not buried in prose, so a client can render the caveat and
            # a reviewer can see it was never claimed otherwise.
            "limitations": [
                "Area-level index over built-up surface, not a per-building "
                "classification.",
                "Sentinel-1 GRD amplitude change is a weaker damage proxy than "
                "InSAR coherence change, which requires SLC products this "
                "project does not ingest.",
                "At 10 m resolution a single building is one to two looks; only "
                "the aggregate over a district is statistically meaningful.",
            ],
            "building_counts": None,
            "building_counts_unavailable_reason": (
                "Counts of destroyed, partially damaged and safe buildings "
                "require ingested building footprints (Google Open Buildings "
                "or Microsoft Building Footprints). None are stored. See "
                "docs/backend-api-gaps.md."
            ),
            "affected_population": None,
            "affected_population_unavailable_reason": (
                "No authoritative population raster (WorldPop, GHS-POP or "
                "GPWv4) is ingested, so an affected-population estimate cannot "
                "be produced without inventing it."
            ),
        }


def classify(damage_index: float, params: DamageParameters = DEFAULT_PARAMETERS) -> str:
    """Damage class for a 0-100 index.

    The brief's thresholds, applied to the index: > 50 destroyed-equivalent,
    25-50 partial, < 25 safe.
    """
    if damage_index > params.destroyed_index:
        return DESTROYED
    if damage_index >= params.partial_index:
        return PARTIAL
    return SAFE


def index_from_change(
    change_db: float, params: DamageParameters = DEFAULT_PARAMETERS
) -> float:
    """Map an absolute backscatter change onto 0-100.

    Linear between the significance floor and the saturation ceiling, clipped
    at both ends. Below the floor the index is 0 — not a small number — because
    a sub-noise change is an absence of evidence, and letting it contribute a
    few points would accumulate into a visible damage figure across a district
    that was never touched.
    """
    magnitude = abs(change_db)
    if magnitude < params.significant_change_db:
        return 0.0
    span = params.saturation_change_db - params.significant_change_db
    if span <= 0:
        return 100.0
    ratio = (magnitude - params.significant_change_db) / span
    return max(0.0, min(100.0, ratio * 100.0))


def assess(
    *,
    region_id: str,
    pre_event_vv_db: Optional[float],
    post_event_vv_db: Optional[float],
    built_up_fraction: Optional[float],
    region_area_km2: Optional[float] = None,
    pre_event_date: Optional[str] = None,
    post_event_date: Optional[str] = None,
    pre_scene_count: Optional[int] = None,
    post_scene_count: Optional[int] = None,
    data_quality: Optional[float] = None,
    params: DamageParameters = DEFAULT_PARAMETERS,
) -> DamageAssessment:
    """Assess one district for post-event damage.

    Returns UNKNOWN — never SAFE — when the inputs cannot support a judgement.
    The difference is operational: SAFE says "we compared two scenes and the
    built-up area is unchanged", UNKNOWN says "we cannot tell", and a district
    nobody has assessed must never be presented as undamaged.
    """
    parameters = {
        "significant_change_db": params.significant_change_db,
        "saturation_change_db": params.saturation_change_db,
        "classification_thresholds": {
            "destroyed_above": params.destroyed_index,
            "partial_from": params.partial_index,
        },
        "min_built_up_fraction": params.min_built_up_fraction,
        "min_data_quality": params.min_data_quality,
    }

    def unknown(reason: str) -> DamageAssessment:
        return DamageAssessment(
            region_id=region_id, level=UNKNOWN, damage_index=None, change_db=None,
            pre_event_vv_db=pre_event_vv_db, post_event_vv_db=post_event_vv_db,
            built_up_area_km2=None, damaged_area_km2=None,
            destroyed_area_km2=None, partial_area_km2=None, safe_area_km2=None,
            damage_density=None, region_area_km2=region_area_km2,
            pre_event_date=pre_event_date, post_event_date=post_event_date,
            data_quality=data_quality, status="insufficient_data",
            reason=reason, parameters=parameters,
        )

    if pre_event_vv_db is None:
        return unknown("no pre-event Sentinel-1 VV observation for this region")
    if post_event_vv_db is None:
        return unknown("no post-event Sentinel-1 VV observation for this region")
    if built_up_fraction is None:
        return unknown(
            "no built-up surface fraction for this region; a damage index over "
            "unknown built-up area cannot be converted to an affected area"
        )
    if built_up_fraction < params.min_built_up_fraction:
        return unknown(
            f"built-up fraction {built_up_fraction:.4f} is below the "
            f"{params.min_built_up_fraction:.4f} needed for an area-level "
            "assessment to describe anything"
        )
    for count, side in ((pre_scene_count, "pre-event"), (post_scene_count, "post-event")):
        if count is not None and count < params.min_scenes_per_side:
            return unknown(
                f"{side} composite has {count} scene(s); "
                f"{params.min_scenes_per_side} required"
            )
    if data_quality is not None and data_quality < params.min_data_quality:
        return unknown(
            f"data quality {data_quality:.0f} below the "
            f"{params.min_data_quality:.0f} needed to report an assessment"
        )

    change = post_event_vv_db - pre_event_vv_db
    damage_index = index_from_change(change, params)
    level = classify(damage_index, params)

    built_up_area = (
        round(built_up_fraction * region_area_km2, 3) if region_area_km2 else None
    )
    damaged_area = (
        round(built_up_area * damage_index / 100.0, 3)
        if built_up_area is not None
        else None
    )
    # The whole built-up area falls into the class the index earned. Splitting
    # it across classes would require a per-pixel index, which is exactly the
    # per-building precision this method does not have.
    destroyed_area = built_up_area if level == DESTROYED else 0.0
    partial_area = built_up_area if level == PARTIAL else 0.0
    safe_area = built_up_area if level == SAFE else 0.0

    density = (
        round(damaged_area / region_area_km2, 5)
        if damaged_area is not None and region_area_km2
        else None
    )

    direction = "brightened" if change > 0 else "darkened"
    area_text = (
        f" across {built_up_area:,.2f} km² of built-up surface"
        if built_up_area
        else ""
    )

    return DamageAssessment(
        region_id=region_id,
        level=level,
        damage_index=round(damage_index, 1),
        change_db=round(change, 2),
        pre_event_vv_db=round(pre_event_vv_db, 2),
        post_event_vv_db=round(post_event_vv_db, 2),
        built_up_area_km2=built_up_area,
        damaged_area_km2=damaged_area,
        destroyed_area_km2=destroyed_area,
        partial_area_km2=partial_area,
        safe_area_km2=safe_area,
        damage_density=density,
        region_area_km2=region_area_km2,
        pre_event_date=pre_event_date,
        post_event_date=post_event_date,
        data_quality=data_quality,
        status="ok",
        reason=(
            f"VV backscatter {direction} by {abs(change):.1f} dB between the "
            f"pre-event and post-event composites{area_text}, a damage index of "
            f"{damage_index:.0f}/100 ({level.lower()})"
        ),
        parameters=parameters,
    )


def summarise(assessments: list[DamageAssessment]) -> dict[str, Any]:
    """District counts and affected area for a set of assessments.

    Counts are of *districts*, never of buildings, and the key names say so.
    """
    scored = [a for a in assessments if a.status == "ok"]
    by_level = {level: 0 for level in DAMAGE_LEVELS}
    for a in scored:
        by_level[a.level] = by_level.get(a.level, 0) + 1

    def total(attr: str) -> Optional[float]:
        values = [getattr(a, attr) for a in scored if getattr(a, attr) is not None]
        return round(sum(values), 3) if values else None

    return {
        "districts_assessed": len(scored),
        "districts_unassessed": len(assessments) - len(scored),
        "districts_by_level": by_level,
        "built_up_area_km2": total("built_up_area_km2"),
        "damaged_area_km2": total("damaged_area_km2"),
        "destroyed_equivalent_area_km2": total("destroyed_area_km2"),
        "partial_damage_area_km2": total("partial_area_km2"),
        "safe_area_km2": total("safe_area_km2"),
        "building_counts": None,
        "affected_population": None,
        "unit_of_assessment": "area",
    }
