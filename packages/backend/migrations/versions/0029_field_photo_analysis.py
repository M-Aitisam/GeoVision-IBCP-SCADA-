"""Colour analysis result on field report photos.

Adds gv_field_report_photos.analysis (jsonb, null = not analysed), written by
app/services/photo_analysis.py. Must run before the API version that maps the
column is deployed: that version selects it whenever it reads a photo.

Revision ID: 0029_field_photo_analysis
Revises: 0028_landgrid_flood
"""
from __future__ import annotations

from alembic import op

revision = "0029_field_photo_analysis"
down_revision = "0028_landgrid_flood"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE gv_field_report_photos ADD COLUMN IF NOT EXISTS analysis jsonb")


def downgrade() -> None:
    op.execute("ALTER TABLE gv_field_report_photos DROP COLUMN IF EXISTS analysis")
