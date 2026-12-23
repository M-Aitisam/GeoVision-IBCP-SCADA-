"""Land-level drought results (landgrid pipeline).

Three tables, all written by packages/ml-pipeline/landgrid/drought_publish.py:

gv_drought_wheat_district   one row per district x wheat harvest year x model:
    wheat drought risk issued at the end of February (probability, level,
    share of farmland squares in each level, main driver). `held_out` is true
    when the row came from a model trained WITHOUT that year (historical
    rows are honest tests). The observed yield outcome is stored next to it
    (`yield_anomaly`, `drought_impact`, `loss_cause`) once known, so the
    prediction can be checked; observed values never overwrite predictions.

gv_drought_wheat_squares    1 km farmland squares for the LATEST season only
    (about 255k rows; history stays in the district table to keep the
    database small). Square centre as lon/lat; cell_id is the landgrid id
    (EPSG:32642 km index).

gv_drought_kharif_condition_district  Kharif (Jun-Aug) drought CONDITION per
    district and year. Not a crop-loss forecast: the model found no skill for
    rice / cotton / sugarcane, so only conditions are published.

Row-level security is enabled with no policies, like the other gv_ tables:
the browser cannot read them directly; the FastAPI backend serves them after
its role checks. Nothing existing is modified; downgrade drops the three
tables.

Revision ID: 0027_landgrid_drought
Revises: 0026_obs_dataset_metric_date
"""
from __future__ import annotations

from alembic import op

revision = "0027_landgrid_drought"
down_revision = "0026_obs_dataset_metric_date"
branch_labels = None
depends_on = None

UPGRADE = """
CREATE TABLE IF NOT EXISTS gv_drought_wheat_district (
    region_id            varchar(32)  NOT NULL,
    harvest_year         integer      NOT NULL,
    model_version        varchar(64)  NOT NULL,
    issued_on            date         NOT NULL,
    held_out             boolean      NOT NULL,
    p_drought            real         NOT NULL,
    risk_level           varchar(16)  NOT NULL,
    share_severe         real,
    share_warning        real,
    share_watch          real,
    main_driver          varchar(64),
    farmland_squares     integer,
    yield_anomaly        real,
    drought_impact       boolean,
    loss_cause           varchar(16),
    created_at           timestamptz  NOT NULL DEFAULT now(),
    PRIMARY KEY (region_id, harvest_year, model_version),
    CONSTRAINT ck_gv_dwd_level CHECK (risk_level IN ('normal','watch','warning','severe')),
    CONSTRAINT ck_gv_dwd_p CHECK (p_drought >= 0 AND p_drought <= 1)
);
CREATE INDEX IF NOT EXISTS ix_gv_dwd_year ON gv_drought_wheat_district (harvest_year);

CREATE TABLE IF NOT EXISTS gv_drought_wheat_squares (
    cell_id              varchar(16)  NOT NULL,
    harvest_year         integer      NOT NULL,
    model_version        varchar(64)  NOT NULL,
    region_id            varchar(32)  NOT NULL,
    lon                  real         NOT NULL,
    lat                  real         NOT NULL,
    p_drought            real         NOT NULL,
    risk_level           varchar(16)  NOT NULL,
    main_driver          varchar(64),
    PRIMARY KEY (cell_id, harvest_year, model_version),
    CONSTRAINT ck_gv_dws_level CHECK (risk_level IN ('normal','watch','warning','severe'))
);
CREATE INDEX IF NOT EXISTS ix_gv_dws_region ON gv_drought_wheat_squares (region_id, harvest_year);

CREATE TABLE IF NOT EXISTS gv_drought_kharif_condition_district (
    region_id            varchar(32)  NOT NULL,
    year                 integer      NOT NULL,
    condition_pct        real,
    share_very_dry       real,
    rain_3m_pct          real,
    soil_pct             real,
    ndvi_pct             real,
    et_ratio_pct         real,
    canal_supply_pct     real,
    method_version       varchar(64)  NOT NULL,
    created_at           timestamptz  NOT NULL DEFAULT now(),
    PRIMARY KEY (region_id, year, method_version)
);

ALTER TABLE gv_drought_wheat_district ENABLE ROW LEVEL SECURITY;
ALTER TABLE gv_drought_wheat_squares ENABLE ROW LEVEL SECURITY;
ALTER TABLE gv_drought_kharif_condition_district ENABLE ROW LEVEL SECURITY;
"""

DOWNGRADE = """
DROP TABLE IF EXISTS gv_drought_kharif_condition_district;
DROP TABLE IF EXISTS gv_drought_wheat_squares;
DROP TABLE IF EXISTS gv_drought_wheat_district;
"""


def upgrade() -> None:
    op.execute(UPGRADE)


def downgrade() -> None:
    op.execute(DOWNGRADE)
