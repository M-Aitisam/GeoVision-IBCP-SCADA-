# packages/backend/app/databases/timestampdb/events.py
"""Hazard events, hotspots, recovery and field verification.

The distinction this module exists to enforce: a satellite observation is not
an event. A flood that lasts nine days produces dozens of observations across
several datasets, and treating each as its own event would give an operator a
list of dozens of "floods" for one flood.

An **event** is a named, persistent thing with a lifecycle. It is created once,
updated as new observations arrive, and resolved when conditions return to
normal. Everything downstream — alerts, replay, recovery monitoring, field
reports — hangs off that identity.

No machine learning anywhere in this layer. State transitions come from
documented deterministic rules over stored values, and every event records the
rule version that produced it so a classification stays interpretable after the
rules change.
"""
from datetime import date, datetime
from typing import Optional

from sqlalchemy import (
    BigInteger,
    Boolean,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.database import Base
from app.databases.timestampdb.models import utcnow


class HazardEvent(Base):
    """One persistent hazard occurrence in one region.

    Reusable across hazard types (§11) rather than a flood-specific table: the
    lifecycle, evidence and severity fields are identical for flood, drought,
    heat and crop stress, and a per-hazard table would mean four copies of the
    same lifecycle logic drifting apart.

    Identity for deduplication is (hazard_type, region_id) among rows that are
    not RESOLVED. A second detection while an event is open updates that event;
    it does not create a sibling.
    """

    __tablename__ = "gv_hazard_events"

    # Human-readable and sortable: FLOOD-2026-0007.
    event_id: Mapped[str] = mapped_column(String(48), primary_key=True)

    hazard_type: Mapped[str] = mapped_column(String(32), nullable=False)
    region_id: Mapped[str] = mapped_column(String(64), nullable=False)
    region_name: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    province: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    district: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)

    # DETECTED | CONFIRMED | ESCALATING | PEAK | DECLINING | RESOLVED
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="DETECTED")
    severity: Mapped[str] = mapped_column(String(24), nullable=False)
    peak_severity: Mapped[Optional[str]] = mapped_column(String(24), nullable=True)

    current_score: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    peak_score: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    onset_score: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    # Points per cycle. Positive means worsening; the sign is what drives the
    # ESCALATING/DECLINING transitions.
    change_rate: Mapped[Optional[float]] = mapped_column(Float, nullable=True)

    first_detected_at: Mapped[date] = mapped_column(Date, nullable=False)
    last_updated_at: Mapped[date] = mapped_column(Date, nullable=False)
    peak_at: Mapped[Optional[date]] = mapped_column(Date, nullable=True)
    resolved_at: Mapped[Optional[date]] = mapped_column(Date, nullable=True)
    duration_days: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    # Consecutive cycles the current status has held, for persistence rules.
    consecutive_periods: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    observation_count: Mapped[int] = mapped_column(Integer, nullable=False, default=1)

    # Flood-specific extent, null for non-areal hazards. Kept on the shared
    # table rather than a subclass table: two nullable columns are cheaper than
    # a join, and no other hazard has needed extra fields yet.
    affected_area_km2: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    peak_area_km2: Mapped[Optional[float]] = mapped_column(Float, nullable=True)

    # What the rules actually saw, so an event can be argued with.
    evidence: Mapped[Optional[dict]] = mapped_column(JSONB, nullable=True)
    source_datasets: Mapped[Optional[dict]] = mapped_column(JSONB, nullable=True)
    reason: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    data_quality: Mapped[Optional[float]] = mapped_column(Float, nullable=True)

    # Operator adjudication, distinct from the automated status.
    verification_status: Mapped[str] = mapped_column(
        String(24), nullable=False, default="UNVERIFIED"
    )
    verified_by: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    verified_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True), nullable=True
    )

    calculation_version: Mapped[str] = mapped_column(String(16), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False
    )

    __table_args__ = (
        Index("ix_event_open", "hazard_type", "region_id", "status"),
        Index("ix_event_recent", "hazard_type", "last_updated_at"),
        Index("ix_event_region", "region_id", "first_detected_at"),
        Index("ix_event_status", "status", "severity"),
    )


class EventObservation(Base):
    """One cycle's snapshot of an event — the replay timeline (§21).

    Append-only. Storing the state at every cycle rather than only the current
    state is what makes historical replay real rather than reconstructed: the
    timeline shows what the system actually believed on each date, not what a
    later recomputation would say.
    """

    __tablename__ = "gv_event_observations"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)

    event_id: Mapped[str] = mapped_column(
        String(48), ForeignKey("gv_hazard_events.event_id", ondelete="CASCADE"),
        nullable=False,
    )
    reference_date: Mapped[date] = mapped_column(Date, nullable=False)

    status: Mapped[str] = mapped_column(String(24), nullable=False)
    severity: Mapped[str] = mapped_column(String(24), nullable=False)
    score: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    affected_area_km2: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    change_from_previous: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    data_quality: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    indicators: Mapped[Optional[dict]] = mapped_column(JSONB, nullable=True)
    transition: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )

    __table_args__ = (
        # One snapshot per event per cycle, so a re-run overwrites rather than
        # appending a duplicate frame to the timeline.
        UniqueConstraint("event_id", "reference_date", name="uq_event_observation"),
        Index("ix_event_obs_timeline", "event_id", "reference_date"),
    )


class HazardHotspot(Base):
    """A cluster of neighbouring regions under the same hazard (§12).

    Spatially contiguous groups matter operationally in a way individual
    districts do not: seven adjacent districts in severe vegetation stress is a
    regional emergency, while seven scattered ones are seven local problems
    with likely different causes.
    """

    __tablename__ = "gv_hazard_hotspots"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)

    cluster_id: Mapped[str] = mapped_column(String(64), nullable=False)
    hazard_type: Mapped[str] = mapped_column(String(32), nullable=False)
    reference_date: Mapped[date] = mapped_column(Date, nullable=False)

    region_ids: Mapped[dict] = mapped_column(JSONB, nullable=False)
    cluster_size: Mapped[int] = mapped_column(Integer, nullable=False)
    average_severity: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    maximum_severity: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    dominant_level: Mapped[Optional[str]] = mapped_column(String(24), nullable=True)
    provinces: Mapped[Optional[dict]] = mapped_column(JSONB, nullable=True)

    first_detected: Mapped[date] = mapped_column(Date, nullable=False)
    # Regions added since the previous cycle; the operational signal is whether
    # a hotspot is spreading, not merely that it exists.
    growth_regions: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    growth_rate: Mapped[Optional[float]] = mapped_column(Float, nullable=True)

    calculation_version: Mapped[str] = mapped_column(String(16), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )

    __table_args__ = (
        UniqueConstraint(
            "cluster_id", "hazard_type", "reference_date", name="uq_hotspot_cycle"
        ),
        Index("ix_hotspot_lookup", "hazard_type", "reference_date"),
    )


class RecoveryMetric(Base):
    """Post-event recovery tracking for one region and indicator (§23).

    Recovery is reported as a *satellite-derived indicator*, never as ecological
    or economic recovery. NDVI returning to its seasonal normal says the
    vegetation signal recovered; it says nothing about whether a farmer was
    compensated or a crop was replanted, and the wording throughout keeps that
    distinction.
    """

    __tablename__ = "gv_recovery_metrics"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)

    event_id: Mapped[str] = mapped_column(
        String(48), ForeignKey("gv_hazard_events.event_id", ondelete="CASCADE"),
        nullable=False,
    )
    region_id: Mapped[str] = mapped_column(String(64), nullable=False)
    metric: Mapped[str] = mapped_column(String(64), nullable=False)
    reference_date: Mapped[date] = mapped_column(Date, nullable=False)

    baseline_value: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    pre_event_value: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    minimum_value: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    current_value: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    # 0-100: how far back toward pre-event the indicator has come.
    recovery_pct: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    days_since_event: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    # RECOVERING | SLOW_RECOVERY | STALLED | RECOVERED | UNKNOWN
    recovery_status: Mapped[str] = mapped_column(String(24), nullable=False)
    trend: Mapped[Optional[str]] = mapped_column(String(16), nullable=True)
    reason: Mapped[Optional[str]] = mapped_column(Text, nullable=True)

    calculation_version: Mapped[str] = mapped_column(String(16), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )

    __table_args__ = (
        UniqueConstraint(
            "event_id", "region_id", "metric", "reference_date",
            name="uq_recovery_identity",
        ),
        Index("ix_recovery_event", "event_id", "reference_date"),
    )


class FieldReport(Base):
    """Ground observation submitted against an alert or event (§20).

    Backend support only in this phase; the Flutter client is future work. The
    schema exists now so field verification can close the loop the moment a
    client is built, and so satellite-derived findings can be confirmed or
    contradicted by someone who was actually there.

    A rejected report is as valuable as a confirmed one: it is the only
    mechanism in the system for discovering that a detection rule is wrong.
    """

    __tablename__ = "gv_field_reports"

    report_id: Mapped[str] = mapped_column(String(48), primary_key=True)

    alert_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    event_id: Mapped[Optional[str]] = mapped_column(String(48), nullable=True)
    region_id: Mapped[str] = mapped_column(String(64), nullable=False)

    reported_by: Mapped[str] = mapped_column(String(128), nullable=False)
    reported_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )
    latitude: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    longitude: Mapped[Optional[float]] = mapped_column(Float, nullable=True)

    hazard_type: Mapped[Optional[str]] = mapped_column(String(32), nullable=True)
    observation: Mapped[str] = mapped_column(Text, nullable=False)
    severity: Mapped[Optional[str]] = mapped_column(String(24), nullable=True)
    notes: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    # A reference (object key / URL), never the image bytes: this database is
    # for time series, not blobs.
    photo_reference: Mapped[Optional[str]] = mapped_column(String(512), nullable=True)

    # The chain of command (app/services/report_workflow.py, migration 0025):
    # pending_operator | in_review | escalated_to_admin | confirmed | rejected
    # | resolved
    verification_status: Mapped[str] = mapped_column(
        String(24), nullable=False, default="pending_operator"
    )
    # The operator's triage: who escalated or resolved it, when, and why.
    triaged_by: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    triaged_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    triage_notes: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    escalated_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    # The last workflow action taken (start_review, escalate, return, ...), so
    # a report an administrator sent back reads as "returned", not as new.
    last_action: Mapped[Optional[str]] = mapped_column(String(24), nullable=True)
    # The operator this report was given to (migration 0031); null = anyone in the district.
    assigned_to: Mapped[Optional[str]] = mapped_column(String(50), nullable=True)
    assigned_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    # reviewed_* is the administrator's final decision, or their return note.
    reviewed_by: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    reviewed_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    review_notes: Mapped[Optional[str]] = mapped_column(Text, nullable=True)

    # Field officer dashboard (migration 0022). All nullable, so reports
    # submitted through the older POST /field route stay valid as they are.
    # report_kind: "field_report" (a planned observation visit) or "incident"
    # (something newly seen that needs attention).
    report_kind: Mapped[Optional[str]] = mapped_column(String(16), nullable=True)
    category: Mapped[Optional[str]] = mapped_column(String(40), nullable=True)
    title: Mapped[Optional[str]] = mapped_column(String(200), nullable=True)
    # When the officer saw it, which can be hours before they submit.
    observed_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    location_description: Mapped[Optional[str]] = mapped_column(String(500), nullable=True)
    # The submitting account's id; reported_by keeps the username for display.
    reporter_user_id: Mapped[Optional[str]] = mapped_column(String(36), nullable=True)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False
    )

    __table_args__ = (
        Index("ix_field_report_reporter", "reporter_user_id", "reported_at"),
        Index("ix_field_report_alert", "alert_id"),
        Index("ix_field_report_event", "event_id"),
        Index("ix_field_report_region", "region_id", "reported_at"),
        Index("ix_field_report_status", "verification_status"),
    )


class AlertHistory(Base):
    """Every state change an alert has been through (§28/§34).

    Separate from `gv_audit_logs`: that table records operator actions across
    the whole system, this one is the alert's own biography and is what the
    alert detail view renders. Keeping them apart means the audit log stays a
    security record rather than becoming a UI data source.
    """

    __tablename__ = "gv_alert_history"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)

    alert_id: Mapped[str] = mapped_column(String(64), nullable=False)
    occurred_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )
    from_status: Mapped[Optional[str]] = mapped_column(String(24), nullable=True)
    to_status: Mapped[str] = mapped_column(String(24), nullable=False)
    from_severity: Mapped[Optional[str]] = mapped_column(String(16), nullable=True)
    to_severity: Mapped[Optional[str]] = mapped_column(String(16), nullable=True)
    # "system" for automated transitions, a username for operator actions.
    actor: Mapped[str] = mapped_column(String(128), nullable=False, default="system")
    note: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    detail: Mapped[Optional[dict]] = mapped_column(JSONB, nullable=True)

    __table_args__ = (Index("ix_alert_history_alert", "alert_id", "occurred_at"),)


class RegionGeometryStats(Base):
    """Derived geometry facts: area and centroid, per region.

    Computed once from the stored boundaries rather than asked of Earth Engine
    per request. Flood extent in km² needs region area, and re-deriving it from
    a 620 KB GeoJSON on every scoring cycle would be wasteful for a number that
    changes only when the boundary source changes.
    """

    __tablename__ = "gv_region_geometry_stats"

    region_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    region_type: Mapped[Optional[str]] = mapped_column(String(32), nullable=True)
    province: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    district: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)

    area_km2: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    centroid_lat: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    centroid_lon: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    bbox_min_lat: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    bbox_min_lon: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    bbox_max_lat: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    bbox_max_lon: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    # Adjacency, precomputed so hotspot clustering is a graph walk in memory
    # rather than a spatial join the database cannot do without PostGIS.
    neighbours: Mapped[Optional[dict]] = mapped_column(JSONB, nullable=True)

    # Built-up surface, for Module 5. A static property of the district like
    # its area, not an observation: GHSL publishes it at five-year epochs, so
    # storing it per cycle in the observation store would be repeating a
    # constant a thousand times. Null until the built-up sync has been run.
    built_up_fraction: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    built_up_area_km2: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    built_up_source: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    built_up_epoch: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)

    source: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    computed_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )


class FloodExtent(Base):
    """Module 3 — the vectorised footprint of detected flood water.

    Separate from `gv_hazard_scores`, which holds the flood *severity* for a
    district, because this holds a different kind of thing: a polygon of where
    the water actually is. A score answers "how bad"; this answers "where", and
    a choropleth over district boundaries cannot.

    The geometry is GeoJSON in JSONB, matching how every other boundary in this
    project is stored — Postgres here has no PostGIS, so there is no geometry
    type to use and no spatial index to build. Queries are by region and date,
    which the unique constraint below indexes.

    Polygons are vectorised and simplified inside Earth Engine before they are
    stored, so what lands here is already bounded in size; nothing downstream
    simplifies a raw mask in the browser.
    """

    __tablename__ = "gv_flood_extent"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    region_id: Mapped[str] = mapped_column(String(64), nullable=False)
    # The SAR acquisition the extent was detected in, not the cycle date.
    observation_date: Mapped[date] = mapped_column(Date, nullable=False)

    #: FeatureCollection of the water polygons within this district.
    geometry: Mapped[Optional[dict]] = mapped_column(JSONB, nullable=True)
    #: Area the polygons cover, computed server-side at vectorisation time.
    water_area_km2: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    #: Area above the district's seasonal baseline — the actual flood signal.
    new_water_area_km2: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    polygon_count: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)

    severity: Mapped[Optional[str]] = mapped_column(String(24), nullable=True)
    #: Vertex tolerance in metres, so a consumer knows the geometry's precision.
    simplify_metres: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    #: dB cut used for the open-water mask, carried for provenance.
    threshold_db: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    max_slope_degrees: Mapped[Optional[float]] = mapped_column(Float, nullable=True)

    source: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    calculation_version: Mapped[str] = mapped_column(String(16), nullable=False)
    computed_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )

    # ---- Module 9.3: pixel-level pre-flood vs during-flood change (fx2) ----
    # From fx2 on, `geometry` is the NEWLY inundated area only (water during
    # the event that was dry in the pre-flood reference), so permanent rivers
    # and reservoirs are not drawn as flood. `water_area_km2` stays "all water
    # during the event"; the split is below.
    #: 'ok' | 'no_pre_reference' | 'no_during_scenes'. Anything but 'ok' has
    #: no geometry: a missing reference is never treated as "all water is new".
    status: Mapped[Optional[str]] = mapped_column(String(24), nullable=True)
    #: Windows the two composites were built from (end inclusive).
    window_start: Mapped[Optional[date]] = mapped_column(Date, nullable=True)
    pre_window_start: Mapped[Optional[date]] = mapped_column(Date, nullable=True)
    pre_window_end: Mapped[Optional[date]] = mapped_column(Date, nullable=True)
    pre_scene_count: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    during_scene_count: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    #: Water in the pre-flood reference: rivers, reservoirs, permanent wetland.
    permanent_water_area_km2: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    #: Water during the event that was dry before it — the flood extent.
    inundation_area_km2: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    #: SRTM low-lying ground in the district, and how much of the new
    #: inundation falls on it. Supporting context only, never flood evidence.
    low_lying_area_km2: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    inundation_low_lying_km2: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    #: The flood event this extent belongs to, when the event engine has one.
    #: A soft link (no FK): an extent is still evidence if the event is purged.
    event_id: Mapped[Optional[str]] = mapped_column(String(48), nullable=True)

    __table_args__ = (
        # The upsert key. Re-running a cycle replaces an extent rather than
        # appending a second polygon set for the same acquisition.
        UniqueConstraint(
            "region_id", "observation_date", name="uq_flood_extent_region_date"
        ),
        # "the most recent extents", which is what the map asks for.
        Index("ix_flood_extent_recent", "observation_date"),
    )


class DamageAssessment(Base):
    """Module 9.5 — one building-level damage run over one district's flood area.

    Holds everything common to the run (windows, scene counts, footprint
    source, status) once, and the count-based aggregates, so the building
    rows stay small. `status` is never 'ok' unless buildings were classified;
    every failure mode has its own value and a human-readable detail.
    """

    __tablename__ = "gv_damage_assessments"

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    region_id: Mapped[str] = mapped_column(String(64), nullable=False)
    province: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    district: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    #: Flood event (Module 9.3/events) and extent the analysis area came from.
    event_id: Mapped[Optional[str]] = mapped_column(String(48), nullable=True)
    flood_extent_date: Mapped[Optional[date]] = mapped_column(Date, nullable=True)
    #: ok | partial | insufficient_sar | no_flood_extent | footprints_unavailable | no_buildings | failed
    status: Mapped[str] = mapped_column(String(32), nullable=False)
    status_detail: Mapped[Optional[str]] = mapped_column(Text, nullable=True)

    pre_window_start: Mapped[Optional[date]] = mapped_column(Date, nullable=True)
    pre_window_end: Mapped[Optional[date]] = mapped_column(Date, nullable=True)
    post_window_start: Mapped[Optional[date]] = mapped_column(Date, nullable=True)
    post_window_end: Mapped[Optional[date]] = mapped_column(Date, nullable=True)
    pre_scene_count: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    post_scene_count: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)

    footprint_source: Mapped[Optional[str]] = mapped_column(String(160), nullable=True)
    #: Footprints inside the analysis area, and how many were stored (capped).
    buildings_in_area: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    buildings_stored: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    invalid_geometries: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)

    destroyed: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    partial: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    safe: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    insufficient: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    damage_density_pct: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    damage_index: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    destroyed_share_pct: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    partial_share_pct: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    #: No authoritative population source is ingested; kept null with a reason.
    affected_population: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    population_status: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)

    parameters: Mapped[Optional[dict]] = mapped_column(JSONB, nullable=True)
    calculation_version: Mapped[str] = mapped_column(String(16), nullable=False)
    requested_by: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    finished_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)

    __table_args__ = (
        Index("ix_damage_assessment_region", "region_id", "started_at"),
        Index("ix_damage_assessment_event", "event_id"),
    )


class BuildingDamage(Base):
    """Module 9.5 — one footprint's verdict in one assessment.

    Compact on purpose (the database is size-limited): windows, source and
    district metadata live on the assessment row; geometry is the simplified
    footprint, not imagery.
    """

    __tablename__ = "gv_building_damage"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    assessment_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("gv_damage_assessments.id", ondelete="CASCADE"), nullable=False
    )
    #: Stable id derived from the footprint's centroid and source.
    building_id: Mapped[str] = mapped_column(String(64), nullable=False)
    region_id: Mapped[str] = mapped_column(String(64), nullable=False)
    #: Null: the project has no tehsil boundaries (see module doc).
    tehsil: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    latitude: Mapped[float] = mapped_column(Float, nullable=False)
    longitude: Mapped[float] = mapped_column(Float, nullable=False)
    area_m2: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    geometry: Mapped[Optional[dict]] = mapped_column(JSONB, nullable=True)
    pixel_count: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    pre_vv_db: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    post_vv_db: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    post_water_fraction: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    change_pct: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    #: DESTROYED | PARTIAL | SAFE | INSUFFICIENT_DATA
    classification: Mapped[str] = mapped_column(String(24), nullable=False)
    reason: Mapped[Optional[str]] = mapped_column(String(48), nullable=True)

    __table_args__ = (
        UniqueConstraint("assessment_id", "building_id", name="uq_building_damage_identity"),
        Index("ix_building_damage_class", "assessment_id", "classification"),
    )
