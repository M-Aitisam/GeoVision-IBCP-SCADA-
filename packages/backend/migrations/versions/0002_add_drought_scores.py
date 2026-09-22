"""Module 9.2 — drought_scores table.

The filename follows the Module 9.2 brief ("0002_add_drought_scores.py"), but
the chain position is decided by the revision ids, not the filename. The
repository head when this was written was 0007_gee_backfill, so this revision
is 0008 and descends from it. Naming it revision "0002" would have forked the
chain.

Additive only: creates one table and touches nothing else.
"""
import sqlalchemy as sa
from alembic import op

revision = "0008_drought_scores"
down_revision = "0007_gee_backfill"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "drought_scores",
        sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
        sa.Column(
            "region_id",
            sa.String(length=64),
            sa.ForeignKey(
                "gv_region_geometry_stats.region_id",
                name="fk_drought_scores_region_id",
            ),
            nullable=False,
        ),
        sa.Column("score_date", sa.Date(), nullable=False),
        sa.Column("drought_score", sa.Integer(), nullable=False),
        sa.Column("severity", sa.String(length=20), nullable=False),
        sa.Column("previous_severity", sa.String(length=20), nullable=True),
        sa.Column("ndvi_scaled", sa.Float(), nullable=True),
        sa.Column("spi_scaled", sa.Float(), nullable=True),
        sa.Column("lst_scaled", sa.Float(), nullable=True),
        sa.Column("ndvi_value", sa.Float(), nullable=True),
        sa.Column("ndvi_observation_date", sa.Date(), nullable=True),
        sa.Column("spi_value", sa.Float(), nullable=True),
        sa.Column("spi_reference_years", sa.Integer(), nullable=True),
        sa.Column("lst_anomaly_c", sa.Float(), nullable=True),
        sa.Column("lst_observation_date", sa.Date(), nullable=True),
        sa.Column("calculation_version", sa.String(length=16), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.UniqueConstraint("region_id", "score_date", name="uq_drought_region_score_date"),
        # Guard the invariants in the database too, not only in Python.
        sa.CheckConstraint(
            "drought_score BETWEEN 0 AND 100", name="ck_drought_score_range"
        ),
        sa.CheckConstraint(
            "severity IN ('Normal','Watch','Moderate','Severe','Extreme')",
            name="ck_drought_severity_label",
        ),
    )
    # No further index: the unique constraint's (region_id, score_date) btree
    # serves both per-district history and DISTINCT ON "latest per district".


def downgrade() -> None:
    op.drop_table("drought_scores")
