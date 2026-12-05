"""One read-only view over live and archived observations.

GIS Command's 5-year and 10-year windows showed "Insufficient data" although
2016-2023 is stored: the window queries read only gee_satellite_observations
(live, from 2024-01-01), while the earlier years are in gv_history_observations
(migration 0023). This view puts the two side by side with the same columns, so
a window that reaches back before the live table finds the archived years.

The archive holds no province/district text, so those are taken from
gv_region_geometry_stats by region_id. The two tables do not overlap in time
(the archive is by definition the years before the live table), so UNION ALL
counts nothing twice. Nothing is copied or modified; dropping the view
restores the previous state exactly.

Also adds an index on the archive by (dataset, metric, observation_date) so a
date-bounded query does not scan every district's rows for a metric.

Revision ID: 0024_all_observations_view
Revises: 0023_history_observations
"""
from __future__ import annotations

from alembic import op

revision = "0024_all_observations_view"
down_revision = "0023_history_observations"
branch_labels = None
depends_on = None


VIEW_SQL = """
CREATE OR REPLACE VIEW gv_all_observations AS
SELECT o.region_id, o.province, o.district, o.tehsil,
       o.dataset, o.metric, o.observation_date, o.value,
       'live'::text AS source
  FROM gee_satellite_observations o
UNION ALL
SELECT h.region_id, g.province, g.district, NULL::varchar AS tehsil,
       h.dataset, h.metric, h.observation_date, h.value,
       'archive'::text AS source
  FROM gv_history_observations h
  LEFT JOIN gv_region_geometry_stats g ON g.region_id = h.region_id
"""


def upgrade() -> None:
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_gv_history_dataset_metric_date "
        "ON gv_history_observations (dataset, metric, observation_date)"
    )
    op.execute(VIEW_SQL)
    # Read-only to API roles, like the tables it reads; RLS on the base
    # tables still applies to anyone querying through PostgREST.
    op.execute("ALTER VIEW gv_all_observations SET (security_invoker = true)")
    op.execute("REVOKE INSERT, UPDATE, DELETE ON gv_all_observations FROM PUBLIC")


def downgrade() -> None:
    op.execute("DROP VIEW IF EXISTS gv_all_observations")
    op.execute("DROP INDEX IF EXISTS ix_gv_history_dataset_metric_date")
