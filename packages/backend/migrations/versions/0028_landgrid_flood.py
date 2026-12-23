"""Land-level flood nowcast results (landgrid pipeline).

Two tables, both written by packages/ml-pipeline/landgrid/flood_publish.py:

gv_flood_nowcast_district   one row per district x issue date x model: chance
    that 1 km farmland squares are under water (>= 30% of the square) during
    the 8 days from the issue date, made with the GFS rain forecast as it was
    issued. Share of squares per risk level, the main reason, and the forecast
    rain. `held_out` is true when the row came from data the model never
    trained on (the test districts, and every district in the test year).
    The radar outcome (`observed_flood_share`) is stored next to it once the
    satellite has passed, so each warning can be checked; observed values
    never overwrite predictions.

gv_flood_nowcast_squares    1 km farmland squares for the LATEST issue only
    (about 255k rows; history stays in the district table to keep the
    database small).

Row-level security is enabled with no policies, like the other gv_ tables:
the browser cannot read them directly; the FastAPI backend serves them after
its role checks. Nothing existing is modified; downgrade drops the two tables.

Revision ID: 0028_landgrid_flood
Revises: 0027_landgrid_drought
"""
from __future__ import annotations

from alembic import op

revision = "0028_landgrid_flood"
down_revision = "0027_landgrid_drought"
branch_labels = None
depends_on = None

UPGRADE = """
CREATE TABLE IF NOT EXISTS gv_flood_nowcast_district (
    region_id            varchar(32)  NOT NULL,
    issued_on            date         NOT NULL,
    model_version        varchar(64)  NOT NULL,
    window_end           date         NOT NULL,
    held_out             boolean      NOT NULL,
    p_mean               real         NOT NULL,
    p_max                real         NOT NULL,
    risk_level           varchar(16)  NOT NULL,
    share_severe         real,
    share_warning        real,
    share_watch          real,
    flooded_now_share    real,
    main_driver          varchar(64),
    rain_forecast_mm     real,
    farmland_squares     integer,
    observed_flood_share real,
    observed_squares     integer,
    created_at           timestamptz  NOT NULL DEFAULT now(),
    PRIMARY KEY (region_id, issued_on, model_version),
    CONSTRAINT ck_gv_fnd_level CHECK (risk_level IN ('normal','watch','warning','severe')),
    CONSTRAINT ck_gv_fnd_p CHECK (p_mean >= 0 AND p_mean <= 1 AND p_max >= 0 AND p_max <= 1)
);
CREATE INDEX IF NOT EXISTS ix_gv_fnd_issued ON gv_flood_nowcast_district (issued_on);

CREATE TABLE IF NOT EXISTS gv_flood_nowcast_squares (
    cell_id              varchar(16)  NOT NULL,
    issued_on            date         NOT NULL,
    model_version        varchar(64)  NOT NULL,
    region_id            varchar(32)  NOT NULL,
    lon                  real         NOT NULL,
    lat                  real         NOT NULL,
    p_flood              real         NOT NULL,
    risk_level           varchar(16)  NOT NULL,
    main_driver          varchar(64),
    wet_now              boolean,
    rain_forecast_mm     real,
    PRIMARY KEY (cell_id, issued_on, model_version),
    CONSTRAINT ck_gv_fns_level CHECK (risk_level IN ('normal','watch','warning','severe')),
    CONSTRAINT ck_gv_fns_p CHECK (p_flood >= 0 AND p_flood <= 1)
);
CREATE INDEX IF NOT EXISTS ix_gv_fns_region ON gv_flood_nowcast_squares (region_id, issued_on);

ALTER TABLE gv_flood_nowcast_district ENABLE ROW LEVEL SECURITY;
ALTER TABLE gv_flood_nowcast_squares ENABLE ROW LEVEL SECURITY;
"""

DOWNGRADE = """
DROP TABLE IF EXISTS gv_flood_nowcast_squares;
DROP TABLE IF EXISTS gv_flood_nowcast_district;
"""


def upgrade() -> None:
    op.execute(UPGRADE)


def downgrade() -> None:
    op.execute(DOWNGRADE)
