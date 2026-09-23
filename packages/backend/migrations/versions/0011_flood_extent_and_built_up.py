"""Modules 3 and 5 — vectorised flood extent, and built-up surface per district

Additive. One new table and four nullable columns; nothing existing is altered,
so flood detection, the hazard scores and the analytics cascade keep working
exactly as before whether or not this has been applied.

`gv_flood_extent` holds *where* the water is, as GeoJSON. It is deliberately
not part of `gv_hazard_scores`, which holds *how bad* it is per district: a
choropleth over district boundaries cannot show a river spilling across one
corner of a district, and a polygon cannot be ranked.

The built-up columns live on `gv_region_geometry_stats` rather than in the
observation store because GHSL publishes built-up surface at five-year epochs.
It is a static property of a district, like its area — writing it per cycle
would repeat a constant across every row of a growing table.

Revision ID: 0011_flood_extent_and_built_up
Revises: 0010_user_last_login
Create Date: 2026-09-23
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0011_flood_extent_and_built_up"
down_revision = "0010_user_last_login"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # ---- where the water is -------------------------------------------------
    op.create_table(
        "gv_flood_extent",
        sa.Column("id", sa.BigInteger(), autoincrement=True, primary_key=True),
        sa.Column("region_id", sa.String(length=64), nullable=False),
        sa.Column("observation_date", sa.Date(), nullable=False),
        sa.Column("geometry", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("water_area_km2", sa.Float(), nullable=True),
        sa.Column("new_water_area_km2", sa.Float(), nullable=True),
        sa.Column("polygon_count", sa.Integer(), nullable=True),
        sa.Column("severity", sa.String(length=24), nullable=True),
        sa.Column("simplify_metres", sa.Float(), nullable=True),
        sa.Column("threshold_db", sa.Float(), nullable=True),
        sa.Column("max_slope_degrees", sa.Float(), nullable=True),
        sa.Column("source", sa.String(length=128), nullable=True),
        sa.Column("calculation_version", sa.String(length=16), nullable=False),
        sa.Column(
            "computed_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.UniqueConstraint(
            "region_id", "observation_date", name="uq_flood_extent_region_date"
        ),
    )
    op.create_index("ix_flood_extent_recent", "gv_flood_extent", ["observation_date"])

    # ---- how much of each district is built on ------------------------------
    for column in (
        sa.Column("built_up_fraction", sa.Float(), nullable=True),
        sa.Column("built_up_area_km2", sa.Float(), nullable=True),
        sa.Column("built_up_source", sa.String(length=128), nullable=True),
        sa.Column("built_up_epoch", sa.Integer(), nullable=True),
    ):
        op.add_column("gv_region_geometry_stats", column)


def downgrade() -> None:
    for name in (
        "built_up_epoch",
        "built_up_source",
        "built_up_area_km2",
        "built_up_fraction",
    ):
        op.drop_column("gv_region_geometry_stats", name)
    op.drop_index("ix_flood_extent_recent", table_name="gv_flood_extent")
    op.drop_table("gv_flood_extent")
