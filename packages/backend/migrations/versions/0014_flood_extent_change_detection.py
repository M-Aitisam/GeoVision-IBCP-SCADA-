"""Module 9.3 — pixel-level pre-flood vs during-flood change on flood extents

Additive: nullable columns on `gv_flood_extent` only. Existing rows keep their
meaning (calculation_version fx1: geometry = all water during the window);
rows written from fx2 on carry the change-detection fields and their geometry
is the newly inundated area only.

Revision ID: 0014_flood_extent_change
Revises: 0013_auth_captcha_challenges
Create Date: 2026-10-04
"""
import sqlalchemy as sa
from alembic import op

revision = "0014_flood_extent_change"
down_revision = "0013_auth_captcha_challenges"
branch_labels = None
depends_on = None

_COLUMNS = (
    sa.Column("status", sa.String(length=24), nullable=True),
    sa.Column("window_start", sa.Date(), nullable=True),
    sa.Column("pre_window_start", sa.Date(), nullable=True),
    sa.Column("pre_window_end", sa.Date(), nullable=True),
    sa.Column("pre_scene_count", sa.Integer(), nullable=True),
    sa.Column("during_scene_count", sa.Integer(), nullable=True),
    sa.Column("permanent_water_area_km2", sa.Float(), nullable=True),
    sa.Column("inundation_area_km2", sa.Float(), nullable=True),
    sa.Column("low_lying_area_km2", sa.Float(), nullable=True),
    sa.Column("inundation_low_lying_km2", sa.Float(), nullable=True),
    sa.Column("event_id", sa.String(length=48), nullable=True),
)


def upgrade() -> None:
    # No new index: progression reads (region_id, observation_date), which the
    # existing uq_flood_extent_region_date constraint already indexes.
    for column in _COLUMNS:
        op.add_column("gv_flood_extent", column)


def downgrade() -> None:
    for column in reversed(_COLUMNS):
        op.drop_column("gv_flood_extent", column.name)
