"""Field operations: PostGIS district boundaries, inspections, AI candidates, evidence

Additive only; nothing existing is dropped or rewritten.

* PostGIS (schema `extensions`, as Supabase recommends) and pg_trgm.
* gv_district_boundaries: the real FAO/GAUL 2015 level-2 polygons the GIS map
  already draws, copied out of the gee_region_geometry cache into a PostGIS
  MultiPolygon column, so "is this point in that district" is answered by
  ST_Covers in the database rather than by a browser. Reload with
  `SELECT gv_refresh_district_boundaries()` after the cache is re-exported.
* gv_admin_localities: tehsil / union council / mouza / village reference
  geometry. Created EMPTY: no reliable dataset of those levels is stored in
  this project. scripts/load_localities.py loads an official file when one is
  supplied; until then the API says the level is not available.
* gv_fieldops_settings: approval policy and detection thresholds.
* gv_inspection_detections: AI/satellite candidates, one row per real
  detection (flood extent patch, hazard event), deduplicated by source.
* gv_inspections: the unified task, whatever created it (ai/admin/officer).
* gv_inspection_events: append-only lifecycle history, written by trigger so
  no status change can escape it.
* gv_inspection_reports, gv_inspection_evidence: field findings and photos,
  append-only (updates and deletes raise).
* gv_inspection_notifications: in-app notices to officers and admins.

Enforcement in the database, not only in the API:
* BEFORE trigger on gv_inspections validates geometry, computes area, checks
  the location lies in the inspection's district (or within the configured
  border margin of it and in no other district), checks the assigned officer
  holds that district, and checks the status transition is allowed.
* RLS on every new table, deny-by-default like 0021/0022: the backend
  connects as the table owner; anon/authenticated get no privileges at all.

Revision ID: 0025_field_operations
Revises: 0024_all_observations_view
Create Date: 2026-12-06
"""
from alembic import op

revision = "0025_field_operations"
down_revision = "0024_all_observations_view"
branch_labels = None
depends_on = None

NEW_TABLES = (
    "gv_district_boundaries",
    "gv_admin_localities",
    "gv_fieldops_settings",
    "gv_inspection_detections",
    "gv_inspections",
    "gv_inspection_events",
    "gv_inspection_reports",
    "gv_inspection_evidence",
    "gv_inspection_notifications",
)

STATUSES = (
    "created", "pending_approval", "assigned", "accepted", "in_progress",
    "submitted", "under_review", "verified", "rejected", "cancelled",
)

# from -> allowed to. Mirrored by app/services/fieldops/lifecycle.py, and a
# unit test checks the two agree.
TRANSITIONS = {
    "created": ("pending_approval", "assigned", "cancelled"),
    "pending_approval": ("assigned", "rejected", "cancelled"),
    "assigned": ("accepted", "assigned", "cancelled"),
    "accepted": ("in_progress", "assigned", "cancelled"),
    "in_progress": ("submitted", "assigned", "cancelled"),
    "submitted": ("under_review", "verified", "rejected", "in_progress"),
    "under_review": ("verified", "rejected", "in_progress"),
    "verified": (),
    "rejected": (),
    "cancelled": (),
}


def _split(sql: str) -> list[str]:
    """Split a script into single statements (asyncpg runs one per call).

    Semicolons inside $$-quoted function bodies, string literals and
    top-level -- comments are not boundaries; top-level comments are dropped.
    """
    out, buf, quoted, literal, i = [], [], False, False, 0
    while i < len(sql):
        if sql.startswith("--", i) and not quoted and not literal:
            end = sql.find("\n", i)
            i = len(sql) if end < 0 else end
            continue
        if sql.startswith("$$", i) and not literal:
            quoted = not quoted
            buf.append("$$")
            i += 2
            continue
        ch = sql[i]
        if ch == "'" and not quoted:
            # '' inside a literal toggles twice, which is still correct.
            literal = not literal
        if ch == ";" and not quoted and not literal:
            stmt = "".join(buf).strip()
            if stmt:
                out.append(stmt)
            buf = []
        else:
            buf.append(ch)
        i += 1
    tail = "".join(buf).strip()
    if tail:
        out.append(tail)
    return out


def _run(sql: str) -> None:
    for stmt in _split(sql):
        op.execute(stmt)


def _in(values) -> str:
    return "(" + ",".join(f"'{v}'" for v in values) + ")"


def _transition_sql() -> str:
    pairs = ",".join(
        f"('{a}','{b}')" for a, targets in TRANSITIONS.items() for b in targets
    )
    return f"""
    CREATE OR REPLACE FUNCTION public.gv_inspection_transition_allowed(old_status text, new_status text)
    RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = public AS $$
      SELECT old_status IS NOT DISTINCT FROM new_status
          OR (old_status, new_status) IN (VALUES {pairs});
    $$;
    """


def upgrade() -> None:
    _run("CREATE SCHEMA IF NOT EXISTS extensions")
    _run("CREATE EXTENSION IF NOT EXISTS postgis WITH SCHEMA extensions")
    _run("CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA extensions")

    # ------------------------------------------------------------ geography
    _run("""
    CREATE TABLE public.gv_district_boundaries (
      region_id varchar(64) PRIMARY KEY REFERENCES public.gv_region_geometry_stats(region_id),
      province varchar(128),
      district varchar(128),
      geom extensions.geometry(MultiPolygon, 4326) NOT NULL,
      source varchar(255) NOT NULL,
      simplify_metres double precision NOT NULL,
      loaded_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX ix_district_boundaries_geom ON public.gv_district_boundaries USING gist (geom);
    """)

    # Loads from the stored export, never from an invented shape. Picks the
    # cache row with the most features (the full 119-district set).
    _run("""
    CREATE OR REPLACE FUNCTION public.gv_refresh_district_boundaries()
    RETURNS integer LANGUAGE plpgsql SET search_path = public, extensions AS $$
    DECLARE
      src record;
      n integer;
    BEGIN
      SELECT cache_key, source, simplify_metres, geojson INTO src
        FROM public.gee_region_geometry
       WHERE feature_count > 0
       ORDER BY feature_count DESC, generated_at DESC
       LIMIT 1;
      IF src IS NULL THEN
        RAISE NOTICE 'no stored district geometry export; gv_district_boundaries left as is';
        RETURN 0;
      END IF;
      WITH f AS (
        SELECT feat->'properties'->>'region_id' AS region_id,
               feat->'properties'->>'province' AS province,
               feat->'properties'->>'district' AS district,
               ST_Multi(ST_CollectionExtract(ST_MakeValid(
                 ST_SetSRID(ST_GeomFromGeoJSON((feat->'geometry')::text), 4326)), 3)) AS geom
          FROM jsonb_array_elements(src.geojson->'features') feat
         WHERE feat->'geometry' IS NOT NULL
      )
      INSERT INTO public.gv_district_boundaries AS b
             (region_id, province, district, geom, source, simplify_metres, loaded_at)
      SELECT f.region_id, f.province, f.district, f.geom, src.source, src.simplify_metres, now()
        FROM f JOIN public.gv_region_geometry_stats s ON s.region_id = f.region_id
       WHERE NOT ST_IsEmpty(f.geom)
      ON CONFLICT (region_id) DO UPDATE
         SET province = EXCLUDED.province, district = EXCLUDED.district, geom = EXCLUDED.geom,
             source = EXCLUDED.source, simplify_metres = EXCLUDED.simplify_metres,
             loaded_at = EXCLUDED.loaded_at;
      GET DIAGNOSTICS n = ROW_COUNT;
      RETURN n;
    END $$;
    DO $$ BEGIN PERFORM public.gv_refresh_district_boundaries(); END $$;
    """)

    _run("""
    CREATE TABLE public.gv_admin_localities (
      id bigserial PRIMARY KEY,
      level varchar(16) NOT NULL CHECK (level IN ('tehsil','union_council','mouza','village')),
      name varchar(200) NOT NULL,
      name_alt varchar(200),
      parent_name varchar(200),
      region_id varchar(64) REFERENCES public.gv_region_geometry_stats(region_id),
      geom extensions.geometry(Geometry, 4326) NOT NULL,
      source varchar(255) NOT NULL,
      source_id varchar(128) NOT NULL,
      loaded_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT uq_locality_source UNIQUE (level, source, source_id)
    );
    CREATE INDEX ix_localities_geom ON public.gv_admin_localities USING gist (geom);
    CREATE INDEX ix_localities_region ON public.gv_admin_localities (region_id, level);
    CREATE INDEX ix_localities_name_trgm ON public.gv_admin_localities
      USING gin (lower(name) extensions.gin_trgm_ops);
    """)

    _run("""
    CREATE OR REPLACE FUNCTION public.gv_district_at(lon double precision, lat double precision)
    RETURNS varchar LANGUAGE sql STABLE SET search_path = public, extensions AS $$
      SELECT region_id FROM public.gv_district_boundaries
       WHERE ST_Covers(geom, ST_SetSRID(ST_MakePoint(lon, lat), 4326))
       ORDER BY region_id LIMIT 1;
    $$;
    """)

    # ------------------------------------------------------------ settings
    _run("""
    CREATE TABLE public.gv_fieldops_settings (
      key varchar(64) PRIMARY KEY,
      value jsonb NOT NULL,
      description text,
      updated_by varchar(50),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    INSERT INTO public.gv_fieldops_settings (key, value, description) VALUES
      ('ai_task_policy', '"require_approval"',
       'require_approval: an AI candidate becomes a task only when an administrator approves it; auto_assign: a task is created and assigned to the district officer immediately'),
      ('officer_discovery_policy', '"require_approval"',
       'require_approval: officer-discovered locations wait for an administrator; auto_assign: they are assigned to the discovering officer immediately'),
      ('ai_min_flood_patch_km2', '1.0', 'Smallest Sentinel-1 inundation patch that becomes a candidate'),
      ('ai_max_flood_patches_per_district', '3', 'Largest N inundation patches per flood extent run'),
      ('ai_max_age_days', '180', 'Detections observed longer ago than this are not turned into candidates'),
      ('duplicate_radius_m', '250', 'An open inspection of the same hazard within this distance is a duplicate'),
      ('border_margin_m', '1000', 'District boundaries are GAUL simplified to 1 km; a point outside its district by less than this, and inside no other district, is accepted and flagged')
    ON CONFLICT (key) DO NOTHING;
    """)

    # ------------------------------------------------------------ detections
    _run("""
    CREATE TABLE public.gv_inspection_detections (
      detection_id varchar(48) PRIMARY KEY,
      hazard varchar(32) NOT NULL CHECK (hazard IN ('flood','drought','crop_stress')),
      region_id varchar(64) NOT NULL REFERENCES public.gv_region_geometry_stats(region_id),
      source_table varchar(48) NOT NULL,
      source_id varchar(128) NOT NULL,
      source_dataset varchar(128),
      model_version varchar(64),
      observed_on date NOT NULL,
      detected_at timestamptz NOT NULL DEFAULT now(),
      severity varchar(32),
      score double precision,
      confidence double precision,
      affected_area_km2 double precision,
      precision varchar(16) NOT NULL CHECK (precision IN ('polygon','district')),
      geom extensions.geometry(MultiPolygon, 4326),
      location extensions.geometry(Point, 4326),
      environment jsonb,
      evidence jsonb,
      status varchar(16) NOT NULL DEFAULT 'candidate' CHECK (status IN ('candidate','tasked','dismissed')),
      decided_by varchar(50),
      decided_at timestamptz,
      decision_notes text,
      dedupe_key varchar(200) NOT NULL UNIQUE,
      CONSTRAINT ck_detection_geom CHECK ((precision = 'polygon') = (geom IS NOT NULL AND location IS NOT NULL))
    );
    CREATE INDEX ix_detections_status ON public.gv_inspection_detections (status, detected_at DESC);
    CREATE INDEX ix_detections_region ON public.gv_inspection_detections (region_id, hazard);
    CREATE INDEX ix_detections_geom ON public.gv_inspection_detections USING gist (geom);
    """)

    # ------------------------------------------------------------ inspections
    _run(f"""
    CREATE TABLE public.gv_inspections (
      inspection_id varchar(48) PRIMARY KEY,
      source varchar(16) NOT NULL CHECK (source IN ('ai','admin','officer')),
      status varchar(24) NOT NULL CHECK (status IN {_in(STATUSES)}),
      hazard varchar(32) NOT NULL CHECK (hazard IN ('flood','drought','crop_stress','other')),
      title varchar(200) NOT NULL,
      instructions text,
      observations text,
      priority varchar(12) NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')),
      due_at timestamptz,
      region_id varchar(64) NOT NULL REFERENCES public.gv_region_geometry_stats(region_id),
      precision varchar(16) NOT NULL CHECK (precision IN ('point','polygon','district')),
      location extensions.geometry(Point, 4326),
      boundary extensions.geometry(MultiPolygon, 4326),
      area_ha double precision,
      containment varchar(16) CHECK (containment IN ('inside','border_margin')),
      position_source varchar(24) CHECK (position_source IN ('gps','map_pin','coordinates','ai_polygon','locality')),
      gps_accuracy_m double precision CHECK (gps_accuracy_m IS NULL OR gps_accuracy_m >= 0),
      position_adjusted boolean NOT NULL DEFAULT false,
      locality_id bigint REFERENCES public.gv_admin_localities(id),
      detection_id varchar(48) REFERENCES public.gv_inspection_detections(detection_id),
      assigned_to varchar(36) REFERENCES public.users(id) ON DELETE SET NULL,
      assigned_by varchar(50),
      assigned_at timestamptz,
      created_by varchar(50) NOT NULL,
      created_by_user_id varchar(36),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      accepted_at timestamptz,
      started_at timestamptz,
      submitted_at timestamptz,
      reviewed_by varchar(50),
      reviewed_at timestamptz,
      review_notes text,
      closed_at timestamptz,
      CONSTRAINT ck_inspection_location CHECK (precision = 'district' OR location IS NOT NULL),
      CONSTRAINT ck_inspection_polygon CHECK (precision <> 'polygon' OR boundary IS NOT NULL)
    );
    CREATE INDEX ix_inspections_assignee ON public.gv_inspections (assigned_to, status);
    CREATE INDEX ix_inspections_region ON public.gv_inspections (region_id, status);
    CREATE INDEX ix_inspections_status ON public.gv_inspections (status, updated_at DESC);
    CREATE INDEX ix_inspections_location ON public.gv_inspections USING gist (location);
    CREATE INDEX ix_inspections_boundary ON public.gv_inspections USING gist (boundary);
    -- One live task per detection: a second scan or a double click cannot
    -- produce two tasks for the same event.
    CREATE UNIQUE INDEX uq_inspection_detection_open ON public.gv_inspections (detection_id)
      WHERE detection_id IS NOT NULL AND status NOT IN ('cancelled','rejected');
    """)

    _run(_transition_sql())

    # Spatial and assignment validation. Raises with SQLSTATE P0001 and a
    # message the API passes to the user.
    _run("""
    CREATE OR REPLACE FUNCTION public.gv_inspection_validate()
    RETURNS trigger LANGUAGE plpgsql SET search_path = public, extensions AS $$
    DECLARE
      d extensions.geometry;
      margin double precision;
      other varchar;
      other_name varchar;
      spatial_changed boolean;
    BEGIN
      IF TG_OP = 'UPDATE' AND NOT public.gv_inspection_transition_allowed(OLD.status, NEW.status) THEN
        RAISE EXCEPTION 'status cannot change from % to %', OLD.status, NEW.status USING ERRCODE = 'P0001';
      END IF;

      spatial_changed := TG_OP = 'INSERT'
        OR NEW.location IS DISTINCT FROM OLD.location
        OR NEW.boundary IS DISTINCT FROM OLD.boundary
        OR NEW.region_id IS DISTINCT FROM OLD.region_id;

      IF spatial_changed THEN
        SELECT geom INTO d FROM public.gv_district_boundaries WHERE region_id = NEW.region_id;
        IF d IS NULL THEN
          RAISE EXCEPTION 'no boundary is stored for district %; location cannot be validated', NEW.region_id
            USING ERRCODE = 'P0001';
        END IF;
        SELECT COALESCE((value #>> '{}')::double precision, 1000) INTO margin
          FROM public.gv_fieldops_settings WHERE key = 'border_margin_m';
        margin := COALESCE(margin, 1000);

        IF NEW.boundary IS NOT NULL THEN
          IF NOT ST_IsValid(NEW.boundary) THEN
            RAISE EXCEPTION 'the land boundary is not a valid polygon (it crosses itself)' USING ERRCODE = 'P0001';
          END IF;
          NEW.area_ha := ST_Area(NEW.boundary::geography) / 10000.0;
          IF NEW.location IS NULL THEN
            NEW.location := ST_PointOnSurface(NEW.boundary);
          END IF;
          -- Every vertex inside the district or within the border margin.
          -- Fast path first: a polygon wholly inside needs no per-vertex test
          -- (detector polygons can carry thousands of vertices).
          IF NOT ST_Covers(d, NEW.boundary) AND EXISTS (
            SELECT 1 FROM ST_DumpPoints(NEW.boundary) p
             WHERE NOT ST_Covers(d, p.geom)
               AND NOT ST_DWithin(p.geom::geography, d::geography, margin)
          ) THEN
            RAISE EXCEPTION 'the land boundary extends outside district %', NEW.region_id USING ERRCODE = 'P0001';
          END IF;
        ELSE
          NEW.area_ha := NULL;
        END IF;

        IF NEW.location IS NULL THEN
          NEW.containment := NULL;
        ELSIF ST_Covers(d, NEW.location) THEN
          NEW.containment := 'inside';
        ELSE
          SELECT b.region_id, b.district INTO other, other_name FROM public.gv_district_boundaries b
           WHERE ST_Covers(b.geom, NEW.location) LIMIT 1;
          IF other IS NOT NULL THEN
            RAISE EXCEPTION 'the location lies in district % (%), not in %', other_name, other, NEW.region_id
              USING ERRCODE = 'P0001';
          ELSIF ST_DWithin(NEW.location::geography, d::geography, margin) THEN
            NEW.containment := 'border_margin';
          ELSE
            RAISE EXCEPTION 'the location is outside district %', NEW.region_id USING ERRCODE = 'P0001';
          END IF;
        END IF;
      END IF;

      IF NEW.assigned_to IS NOT NULL AND (TG_OP = 'INSERT'
          OR NEW.assigned_to IS DISTINCT FROM OLD.assigned_to
          OR NEW.region_id IS DISTINCT FROM OLD.region_id) THEN
        IF NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = NEW.assigned_to AND u.role = 'field_officer' AND u.is_active) THEN
          RAISE EXCEPTION 'inspections can only be assigned to an active field officer account' USING ERRCODE = 'P0001';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM public.gv_officer_districts o
                        WHERE o.user_id = NEW.assigned_to AND o.region_id = NEW.region_id) THEN
          RAISE EXCEPTION 'the officer is not assigned to district %', NEW.region_id USING ERRCODE = 'P0001';
        END IF;
      END IF;

      IF NEW.status IN ('assigned','accepted','in_progress') AND NEW.assigned_to IS NULL
         AND (TG_OP = 'INSERT' OR NEW.status IS DISTINCT FROM OLD.status) THEN
        RAISE EXCEPTION 'status % needs an assigned officer', NEW.status USING ERRCODE = 'P0001';
      END IF;

      NEW.updated_at := now();
      RETURN NEW;
    END $$;
    CREATE TRIGGER trg_inspection_validate BEFORE INSERT OR UPDATE ON public.gv_inspections
      FOR EACH ROW EXECUTE FUNCTION public.gv_inspection_validate();
    """)

    # ------------------------------------------------------------ history
    _run("""
    CREATE TABLE public.gv_inspection_events (
      id bigserial PRIMARY KEY,
      inspection_id varchar(48) NOT NULL REFERENCES public.gv_inspections(inspection_id),
      occurred_at timestamptz NOT NULL DEFAULT now(),
      actor varchar(128) NOT NULL,
      actor_role varchar(32),
      action varchar(48) NOT NULL,
      from_status varchar(24),
      to_status varchar(24),
      from_officer varchar(36),
      to_officer varchar(36),
      remarks text,
      detail jsonb
    );
    CREATE INDEX ix_inspection_events ON public.gv_inspection_events (inspection_id, occurred_at);

    -- The API sets gv.actor / gv.actor_role / gv.action / gv.remarks for the
    -- transaction (set_config(..., true)); a change made any other way is
    -- still recorded, attributed to the database role.
    CREATE OR REPLACE FUNCTION public.gv_inspection_log()
    RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
    DECLARE
      act text := NULLIF(current_setting('gv.action', true), '');
    BEGIN
      IF TG_OP = 'INSERT' OR NEW.status IS DISTINCT FROM OLD.status
         OR NEW.assigned_to IS DISTINCT FROM OLD.assigned_to THEN
        INSERT INTO public.gv_inspection_events
          (inspection_id, actor, actor_role, action, from_status, to_status, from_officer, to_officer, remarks)
        VALUES (
          NEW.inspection_id,
          COALESCE(NULLIF(current_setting('gv.actor', true), ''), 'db:' || current_user),
          NULLIF(current_setting('gv.actor_role', true), ''),
          COALESCE(act, CASE WHEN TG_OP = 'INSERT' THEN 'create'
                             WHEN NEW.status IS DISTINCT FROM OLD.status THEN 'status_change'
                             ELSE 'reassign' END),
          CASE WHEN TG_OP = 'UPDATE' THEN OLD.status END,
          NEW.status,
          CASE WHEN TG_OP = 'UPDATE' THEN OLD.assigned_to END,
          NEW.assigned_to,
          NULLIF(current_setting('gv.remarks', true), '')
        );
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER trg_inspection_log AFTER INSERT OR UPDATE ON public.gv_inspections
      FOR EACH ROW EXECUTE FUNCTION public.gv_inspection_log();
    """)

    # ------------------------------------------------------------ reports/evidence
    _run("""
    CREATE TABLE public.gv_inspection_reports (
      id bigserial PRIMARY KEY,
      inspection_id varchar(48) NOT NULL REFERENCES public.gv_inspections(inspection_id),
      submitted_by varchar(50) NOT NULL,
      submitted_by_user_id varchar(36),
      submitted_at timestamptz NOT NULL DEFAULT now(),
      observed_at timestamptz NOT NULL,
      location extensions.geometry(Point, 4326) NOT NULL,
      gps_accuracy_m double precision,
      position_source varchar(24) NOT NULL CHECK (position_source IN ('gps','map_pin','coordinates')),
      position_adjusted boolean NOT NULL DEFAULT false,
      containment varchar(16),
      boundary extensions.geometry(MultiPolygon, 4326),
      area_ha double precision,
      observed_condition varchar(32) NOT NULL CHECK (observed_condition IN
        ('normal','drought_affected','flood_affected','crop_stress','mixed','not_agricultural','not_accessible')),
      severity varchar(16) CHECK (severity IN ('low','moderate','high','critical')),
      drought_findings text,
      flood_findings text,
      stress_findings text,
      notes text,
      verification_result varchar(24) NOT NULL CHECK (verification_result IN
        ('confirmed','partially_confirmed','not_confirmed','inconclusive'))
    );
    CREATE INDEX ix_inspection_reports ON public.gv_inspection_reports (inspection_id, submitted_at);

    CREATE TABLE public.gv_inspection_evidence (
      id bigserial PRIMARY KEY,
      inspection_id varchar(48) NOT NULL REFERENCES public.gv_inspections(inspection_id),
      report_id bigint REFERENCES public.gv_inspection_reports(id),
      storage_path varchar(512) NOT NULL UNIQUE,
      content_type varchar(32) NOT NULL,
      size_bytes integer NOT NULL,
      sha256 char(64) NOT NULL,
      latitude double precision,
      longitude double precision,
      caption varchar(300),
      uploaded_by varchar(50) NOT NULL,
      uploaded_by_user_id varchar(36),
      uploaded_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX ix_inspection_evidence ON public.gv_inspection_evidence (inspection_id);

    -- Report location must lie in the inspection's district (same margin rule).
    CREATE OR REPLACE FUNCTION public.gv_inspection_report_validate()
    RETURNS trigger LANGUAGE plpgsql SET search_path = public, extensions AS $$
    DECLARE
      d extensions.geometry;
      rid varchar;
      margin double precision;
    BEGIN
      SELECT i.region_id, b.geom INTO rid, d FROM public.gv_inspections i
        JOIN public.gv_district_boundaries b ON b.region_id = i.region_id
       WHERE i.inspection_id = NEW.inspection_id;
      SELECT COALESCE((value #>> '{}')::double precision, 1000) INTO margin
        FROM public.gv_fieldops_settings WHERE key = 'border_margin_m';
      margin := COALESCE(margin, 1000);
      IF ST_Covers(d, NEW.location) THEN
        NEW.containment := 'inside';
      ELSIF ST_DWithin(NEW.location::geography, d::geography, margin)
            AND NOT EXISTS (SELECT 1 FROM public.gv_district_boundaries o WHERE o.region_id <> rid AND ST_Covers(o.geom, NEW.location)) THEN
        NEW.containment := 'border_margin';
      ELSE
        RAISE EXCEPTION 'the reported position is outside district %', rid USING ERRCODE = 'P0001';
      END IF;
      IF NEW.boundary IS NOT NULL THEN
        IF NOT ST_IsValid(NEW.boundary) THEN
          RAISE EXCEPTION 'the land boundary is not a valid polygon (it crosses itself)' USING ERRCODE = 'P0001';
        END IF;
        NEW.area_ha := ST_Area(NEW.boundary::geography) / 10000.0;
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER trg_inspection_report_validate BEFORE INSERT ON public.gv_inspection_reports
      FOR EACH ROW EXECUTE FUNCTION public.gv_inspection_report_validate();

    -- Evidence and history are never edited or removed.
    CREATE OR REPLACE FUNCTION public.gv_append_only()
    RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
    BEGIN
      RAISE EXCEPTION '% is append-only: original evidence and history are preserved', TG_TABLE_NAME
        USING ERRCODE = 'P0001';
    END $$;
    CREATE TRIGGER trg_events_append_only BEFORE UPDATE OR DELETE ON public.gv_inspection_events
      FOR EACH ROW EXECUTE FUNCTION public.gv_append_only();
    CREATE TRIGGER trg_reports_append_only BEFORE UPDATE OR DELETE ON public.gv_inspection_reports
      FOR EACH ROW EXECUTE FUNCTION public.gv_append_only();
    CREATE TRIGGER trg_evidence_append_only BEFORE UPDATE OR DELETE ON public.gv_inspection_evidence
      FOR EACH ROW EXECUTE FUNCTION public.gv_append_only();
    -- Inspections are cancelled, never deleted.
    CREATE TRIGGER trg_inspections_no_delete BEFORE DELETE ON public.gv_inspections
      FOR EACH ROW EXECUTE FUNCTION public.gv_append_only();
    """)

    _run("""
    CREATE TABLE public.gv_inspection_notifications (
      id bigserial PRIMARY KEY,
      user_id varchar(36) NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
      inspection_id varchar(48) REFERENCES public.gv_inspections(inspection_id),
      kind varchar(32) NOT NULL,
      message text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      read_at timestamptz,
      email_status varchar(16),
      email_error text
    );
    CREATE INDEX ix_inspection_notifications_user ON public.gv_inspection_notifications (user_id, read_at, created_at DESC);
    """)

    # ------------------------------------------------------------ lockdown
    for table in NEW_TABLES:
        _run(f"ALTER TABLE public.{table} ENABLE ROW LEVEL SECURITY")
    funcs = (
        "public.gv_refresh_district_boundaries()",
        "public.gv_district_at(double precision, double precision)",
        "public.gv_inspection_transition_allowed(text, text)",
        "public.gv_inspection_validate()",
        "public.gv_inspection_log()",
        "public.gv_inspection_report_validate()",
        "public.gv_append_only()",
    )
    _run(f"""
    DO $$
    BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')
         AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        REVOKE ALL ON {", ".join("public." + t for t in NEW_TABLES)} FROM anon, authenticated;
        REVOKE ALL ON SEQUENCE public.gv_admin_localities_id_seq, public.gv_inspection_events_id_seq,
          public.gv_inspection_reports_id_seq, public.gv_inspection_evidence_id_seq,
          public.gv_inspection_notifications_id_seq FROM anon, authenticated;
        REVOKE EXECUTE ON FUNCTION {", ".join(funcs)} FROM PUBLIC, anon, authenticated;
      END IF;
    END $$;
    """)


def downgrade() -> None:
    # PostGIS and pg_trgm are left installed: other objects may depend on them.
    for table in reversed(NEW_TABLES):
        op.execute(f"DROP TABLE IF EXISTS public.{table} CASCADE")
    for fn in (
        "gv_refresh_district_boundaries()",
        "gv_district_at(double precision, double precision)",
        "gv_inspection_transition_allowed(text, text)",
        "gv_inspection_validate()",
        "gv_inspection_log()",
        "gv_inspection_report_validate()",
        "gv_append_only()",
    ):
        op.execute(f"DROP FUNCTION IF EXISTS public.{fn}")
