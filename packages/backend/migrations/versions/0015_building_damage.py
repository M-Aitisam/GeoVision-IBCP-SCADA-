"""Module 9.5 — building-level damage assessment tables

Additive: two new tables, nothing existing altered. `gv_damage_assessments`
holds one row per district run (windows, source, status, count aggregates);
`gv_building_damage` one compact row per footprint verdict.

Same Row Level Security treatment as the other tables added since 0012: RLS
on with no policies, and no grants for Supabase's anon/authenticated API
roles, so only the backend (table owner) reads them.

Revision ID: 0015_building_damage
Revises: 0014_flood_extent_change
Create Date: 2026-10-05
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0015_building_damage"
down_revision = "0014_flood_extent_change"
branch_labels = None
depends_on = None

_TABLES = ("gv_damage_assessments", "gv_building_damage")


def upgrade() -> None:
    op.create_table(
        "gv_damage_assessments",
        sa.Column("id", sa.String(length=36), primary_key=True),
        sa.Column("region_id", sa.String(length=64), nullable=False),
        sa.Column("province", sa.String(length=128), nullable=True),
        sa.Column("district", sa.String(length=128), nullable=True),
        sa.Column("event_id", sa.String(length=48), nullable=True),
        sa.Column("flood_extent_date", sa.Date(), nullable=True),
        sa.Column("status", sa.String(length=32), nullable=False),
        sa.Column("status_detail", sa.Text(), nullable=True),
        sa.Column("pre_window_start", sa.Date(), nullable=True),
        sa.Column("pre_window_end", sa.Date(), nullable=True),
        sa.Column("post_window_start", sa.Date(), nullable=True),
        sa.Column("post_window_end", sa.Date(), nullable=True),
        sa.Column("pre_scene_count", sa.Integer(), nullable=True),
        sa.Column("post_scene_count", sa.Integer(), nullable=True),
        sa.Column("footprint_source", sa.String(length=160), nullable=True),
        sa.Column("buildings_in_area", sa.Integer(), nullable=True),
        sa.Column("buildings_stored", sa.Integer(), nullable=True),
        sa.Column("invalid_geometries", sa.Integer(), nullable=True),
        sa.Column("destroyed", sa.Integer(), nullable=True),
        sa.Column("partial", sa.Integer(), nullable=True),
        sa.Column("safe", sa.Integer(), nullable=True),
        sa.Column("insufficient", sa.Integer(), nullable=True),
        sa.Column("damage_density_pct", sa.Float(), nullable=True),
        sa.Column("damage_index", sa.Float(), nullable=True),
        sa.Column("destroyed_share_pct", sa.Float(), nullable=True),
        sa.Column("partial_share_pct", sa.Float(), nullable=True),
        sa.Column("affected_population", sa.Integer(), nullable=True),
        sa.Column("population_status", sa.String(length=64), nullable=True),
        sa.Column("parameters", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("calculation_version", sa.String(length=16), nullable=False),
        sa.Column("requested_by", sa.String(length=64), nullable=True),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_damage_assessment_region", "gv_damage_assessments", ["region_id", "started_at"])
    op.create_index("ix_damage_assessment_event", "gv_damage_assessments", ["event_id"])

    op.create_table(
        "gv_building_damage",
        sa.Column("id", sa.BigInteger(), autoincrement=True, primary_key=True),
        sa.Column(
            "assessment_id",
            sa.String(length=36),
            sa.ForeignKey("gv_damage_assessments.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("building_id", sa.String(length=64), nullable=False),
        sa.Column("region_id", sa.String(length=64), nullable=False),
        sa.Column("tehsil", sa.String(length=128), nullable=True),
        sa.Column("latitude", sa.Float(), nullable=False),
        sa.Column("longitude", sa.Float(), nullable=False),
        sa.Column("area_m2", sa.Float(), nullable=True),
        sa.Column("geometry", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("pixel_count", sa.Integer(), nullable=True),
        sa.Column("pre_vv_db", sa.Float(), nullable=True),
        sa.Column("post_vv_db", sa.Float(), nullable=True),
        sa.Column("post_water_fraction", sa.Float(), nullable=True),
        sa.Column("change_pct", sa.Float(), nullable=True),
        sa.Column("classification", sa.String(length=24), nullable=False),
        sa.Column("reason", sa.String(length=48), nullable=True),
        sa.UniqueConstraint("assessment_id", "building_id", name="uq_building_damage_identity"),
        sa.CheckConstraint(
            "classification IN ('DESTROYED','PARTIAL','SAFE','INSUFFICIENT_DATA')",
            name="ck_building_damage_class",
        ),
    )
    op.create_index("ix_building_damage_class", "gv_building_damage", ["assessment_id", "classification"])

    for table in _TABLES:
        op.execute(f"ALTER TABLE public.{table} ENABLE ROW LEVEL SECURITY")
    tables = ", ".join(f"public.{t}" for t in _TABLES)
    op.execute(
        f"""
        DO $$
        BEGIN
          IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
            EXECUTE 'REVOKE ALL ON {tables} FROM anon';
            EXECUTE 'REVOKE ALL ON SEQUENCE public.gv_building_damage_id_seq FROM anon';
          END IF;
          IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
            EXECUTE 'REVOKE ALL ON {tables} FROM authenticated';
            EXECUTE 'REVOKE ALL ON SEQUENCE public.gv_building_damage_id_seq FROM authenticated';
          END IF;
        END
        $$;
        """
    )


def downgrade() -> None:
    op.drop_index("ix_building_damage_class", table_name="gv_building_damage")
    op.drop_table("gv_building_damage")
    op.drop_index("ix_damage_assessment_event", table_name="gv_damage_assessments")
    op.drop_index("ix_damage_assessment_region", table_name="gv_damage_assessments")
    op.drop_table("gv_damage_assessments")
