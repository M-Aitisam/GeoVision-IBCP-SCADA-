"""Index observations by (dataset, metric, observation_date).

Every window, trend, coverage and baseline query filters the observation
table on dataset, metric and a range of observation_date. The existing
composite index ix_gee_obs_dataset_metric_time is on observation_timestamp,
which those queries never filter on, and ix_gee_obs_metric_date (0003) lacks
the dataset, so NDVI (stored for both MOD13Q1 and Sentinel-2) is read for both
products and filtered row by row. This index serves the exact predicate.

The archive (gv_history_observations) already has the same index (0024).

Size: roughly 20-30 MB at ~650k rows. On a database near its plan's size
limit, run this after space has been freed. CREATE INDEX holds a write lock
on the table while it builds (seconds at this size); ingestion waits for it.
Nothing is copied, modified or deleted; downgrade drops the index.

Revision ID: 0026_obs_dataset_metric_date
Revises: 4e9f4ef77478
"""
from __future__ import annotations

from alembic import op

revision = "0026_obs_dataset_metric_date"
down_revision = "4e9f4ef77478"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_gee_obs_dataset_metric_date "
        "ON gee_satellite_observations (dataset, metric, observation_date)"
    )


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS ix_gee_obs_dataset_metric_date")
