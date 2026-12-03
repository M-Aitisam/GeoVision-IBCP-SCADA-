"""Row-level security on every public table

The Supabase audit (2026-12-03) found 33 of the 42 public tables with RLS off.
The anon and authenticated roles had no SELECT/INSERT/UPDATE/DELETE grant on
them, so the Data API could not read them, but they still held TRUNCATE,
TRIGGER and REFERENCES, and one future GRANT would have exposed a table with
no policy behind it.

This enables RLS (deny-by-default: no policies are added) on each of those
tables and revokes the leftover privileges from the two API roles. The backend,
the GitHub Actions jobs and Alembic connect as `postgres`, the owner of every
table, and RLS does not apply to a table's owner unless it is FORCEd (it is
not), so nothing the application does changes. No data is touched.

Revision ID: 0021_rls_lockdown
Revises: 0020_history_archive
Create Date: 2026-12-03
"""
from alembic import op

revision = "0021_rls_lockdown"
down_revision = "0020_history_archive"
branch_labels = None
depends_on = None

#: Tables found with RLS disabled. Missing ones (e.g. the one-off backup
#: tables in another environment) are skipped.
TABLES = (
    "alembic_version", "auth_refresh_tokens", "drought_scores",
    "gee_backfill_progress", "gee_backfill_progress_backup_20260919",
    "gee_ingestion_checkpoints", "gee_ingestion_locks", "gee_ingestion_runs",
    "gee_region_geometry", "gee_satellite_observations",
    "gv_alert_history", "gv_alert_notifications", "gv_alert_subscriptions",
    "gv_alerts", "gv_audit_logs", "gv_daily_briefs", "gv_dataset_registry",
    "gv_derived_features", "gv_device_tokens", "gv_event_observations",
    "gv_field_reports", "gv_flood_extent", "gv_hazard_events",
    "gv_hazard_hotspots", "gv_hazard_scores", "gv_metric_baselines",
    "gv_model_versions", "gv_pipeline_stage_runs", "gv_predictions",
    "gv_recovery_metrics", "gv_region_geometry_stats", "role_page_permissions",
    "sentinel1_chunks_backup",
)

API_ROLES = ("anon", "authenticated")


def _each_table(sql: str) -> str:
    names = ", ".join(f"'{t}'" for t in TABLES)
    return f"""
    DO $$
    DECLARE t text;
    BEGIN
      FOREACH t IN ARRAY ARRAY[{names}] LOOP
        IF to_regclass('public.' || quote_ident(t)) IS NOT NULL THEN
          EXECUTE format({sql!r}, t);
        END IF;
      END LOOP;
    END $$;
    """


def _api_roles_exist() -> str:
    return " AND ".join(f"EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '{r}')" for r in API_ROLES)


def upgrade() -> None:
    op.execute(_each_table("ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY"))
    roles = ", ".join(API_ROLES)
    op.execute(f"""
    DO $$
    BEGIN
      IF {_api_roles_exist()} THEN
        REVOKE TRUNCATE, TRIGGER, REFERENCES ON ALL TABLES IN SCHEMA public FROM {roles};
      END IF;
    END $$;
    """)


def downgrade() -> None:
    op.execute(_each_table("ALTER TABLE public.%I DISABLE ROW LEVEL SECURITY"))
    roles = ", ".join(API_ROLES)
    op.execute(f"""
    DO $$
    BEGIN
      IF {_api_roles_exist()} THEN
        GRANT TRUNCATE, TRIGGER, REFERENCES ON ALL TABLES IN SCHEMA public TO {roles};
      END IF;
    END $$;
    """)
