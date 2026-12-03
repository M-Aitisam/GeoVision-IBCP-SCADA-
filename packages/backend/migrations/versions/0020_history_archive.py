"""Observation history archive

The live gee_satellite_observations table keeps 2024 onward only (the free
tier is ~500 MB and raw rows cost ~55 MB a year). Training needs 2016 onward:
SPI-3, the clip bounds and the climatologies are fitted on those years. Until
now the earlier years existed only as a CSV export on one laptop.

This table keeps them in the project's own database, compactly: one row per
calendar year holding that year's model-ready observations (mapped metric,
non-null value, not quality-UNUSABLE; exactly what preprocess/load.py keeps)
as a zstd-compressed Parquet file, with its SHA-256, row count and per-dataset
coverage. packages/ml-pipeline/history/archive.py builds and reads it.

Rows are never overwritten: a rebuilt year is inserted with a new checksum and
the previous row gets superseded_at, so any earlier training run can still be
reproduced from the copy it used.

Revision ID: 0020_history_archive
Revises: 0019_auth_refresh_tokens
Create Date: 2026-12-03
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0020_history_archive"
down_revision = "0019_auth_refresh_tokens"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "gv_history_archive",
        sa.Column("id", sa.BigInteger(), sa.Identity(), primary_key=True),
        sa.Column("year", sa.Integer(), nullable=False),
        sa.Column("format", sa.String(length=32), nullable=False, server_default="parquet-zstd"),
        sa.Column("schema_version", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("source", sa.Text(), nullable=False),
        sa.Column("rows", sa.BigInteger(), nullable=False),
        sa.Column("regions", sa.Integer(), nullable=False),
        sa.Column("date_min", sa.Date(), nullable=False),
        sa.Column("date_max", sa.Date(), nullable=False),
        # {"<dataset column>": {"rows": n, "regions": n, "days": n, "first": d, "last": d}}
        sa.Column("coverage", postgresql.JSONB(), nullable=False),
        sa.Column("content_sha256", sa.String(length=64), nullable=False),
        sa.Column("bytes", sa.Integer(), nullable=False),
        sa.Column("payload", sa.LargeBinary(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("superseded_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint("year BETWEEN 2000 AND 2100", name="ck_history_archive_year"),
        sa.CheckConstraint("rows >= 0 AND bytes > 0", name="ck_history_archive_sizes"),
        sa.UniqueConstraint("year", "content_sha256", name="uq_history_archive_year_content"),
    )
    # At most one current copy per year.
    op.create_index(
        "uq_history_archive_current_year", "gv_history_archive", ["year"],
        unique=True, postgresql_where=sa.text("superseded_at IS NULL"),
    )
    # Not reachable through the Supabase Data API: the backend and jobs connect
    # as the table owner, which RLS does not restrict.
    op.execute("ALTER TABLE gv_history_archive ENABLE ROW LEVEL SECURITY")


def downgrade() -> None:
    op.drop_index("uq_history_archive_current_year", table_name="gv_history_archive")
    op.drop_table("gv_history_archive")
