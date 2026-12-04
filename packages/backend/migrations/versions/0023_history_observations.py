"""Queryable observation history (2016 onward) for baselines and SPI

gv_history_archive (0020) keeps the years before the live table as one
compressed Parquet file per year: compact, checksummed, and readable by the
ML pipeline, but not by SQL. The analytics baselines and the weekly Drought
Score's SPI are computed in SQL from gee_satellite_observations, which keeps
2024 onward only, so every "seasonal normal" rested on at most three years and
SPI (which needs ten prior years of rainfall) could not run at all.

This table is the same history in a form SQL can aggregate: one row per
district, dataset, metric and day, the day's mean value and how many archive
rows it came from. It is derived, never edited by hand:
packages/ml-pipeline/history/expand.py fills it from the current archive
copies (checksums verified), idempotently. Restoring the raw rows to the live
table instead would cost ~460 MB for 2016-2023, past the free tier's 500 MB;
this table holds the same years in ~73 MB (498k rows, about half of it the
primary-key index), roughly 9 MB per archived year.

Consumers read an archived day only when the live table has no usable row for
the same district, dataset, metric and day, so a day is never counted twice.

Revision ID: 0023_history_observations
Revises: 0022_field_officer
Create Date: 2026-12-04
"""
import sqlalchemy as sa
from alembic import op

revision = "0023_history_observations"
down_revision = "0022_field_officer"
branch_labels = None
depends_on = None

API_ROLES = ("anon", "authenticated")


def upgrade() -> None:
    op.create_table(
        "gv_history_observations",
        sa.Column("dataset", sa.String(length=32), nullable=False),
        sa.Column("metric", sa.String(length=32), nullable=False),
        sa.Column("region_id", sa.String(length=64), nullable=False),
        sa.Column("observation_date", sa.Date(), nullable=False),
        sa.Column("value", sa.Float(), nullable=False),
        # Archive rows averaged into this day (scene products can have several).
        sa.Column("source_rows", sa.SmallInteger(), nullable=False, server_default="1"),
        # Provenance: the gv_history_archive year (current copy) it came from.
        sa.Column("archive_year", sa.SmallInteger(), nullable=False),
        sa.PrimaryKeyConstraint("dataset", "metric", "region_id", "observation_date",
                                name="pk_history_observations"),
        sa.CheckConstraint("source_rows >= 1", name="ck_history_observations_rows"),
    )
    # Not reachable through the Supabase Data API, like every other table
    # (0021): the backend and jobs connect as the owner.
    op.execute("ALTER TABLE gv_history_observations ENABLE ROW LEVEL SECURITY")
    roles = ", ".join(API_ROLES)
    exists = " AND ".join(f"EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '{r}')" for r in API_ROLES)
    op.execute(f"""
    DO $$
    BEGIN
      IF {exists} THEN
        REVOKE ALL ON gv_history_observations FROM {roles};
      END IF;
    END $$;
    """)


def downgrade() -> None:
    op.drop_table("gv_history_observations")
