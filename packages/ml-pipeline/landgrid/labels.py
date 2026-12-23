"""District crop-yield labels for the drought model, keyed by our district codes.

    python -m landgrid.labels

Source: labels/yield_labels.csv from github.com/Anis29017/crop-yield-mlops
(MIT; data/raw/yield_labels.csv, downloaded 2026-12-18). One row per district x
crop x year, 1981-2025, wheat / rice / cotton / sugarcane. It is a research
compilation of PBS (1981-2009), provincial Crop Reporting Service and
Development Statistics (2009-2020) and MNFSR (2020-2025) tables, not an
official release: spot-check against the originals before reporting results.

Writes labels/yields_by_district.parquet with our GAUL `district_code` plus
`yield_anomaly`: the yield relative to the district's own trend, so slow gains
from seeds and fertiliser are not read as "no drought". The trend is the median
of the same district and crop in the 3 years either side, LEAVING THE YEAR
ITSELF OUT (otherwise a bad year is often its own "normal"); at least 4 of
those 6 years must exist.

Season years (checked against official national totals, e.g. wheat 2001 =
19.02 Mt = 2000-01, rice 2022 = 7.32 Mt): wheat `year` is the harvest year of
the Rabi season (Nov of year-1 to Apr of year); rice, cotton and sugarcane
`year` is the Kharif sowing year.

Not every yield loss is drought, so each row gets flags and a `cause`:
  flood  radar (Sentinel-1): the season's peak share of flooded farmland
         squares is >= 5 points above the district's own median season
         (so rice paddies and seasonal wetlands are not counted) (2017+), or a documented major flood season
         before 2017 (FLOOD_SEASONS, province level)
  pest   documented pest seasons (PEST_SEASONS)
  quality: small_area (< 2000 ha: a few fields, noisy), repeated (same yield
         as the year before: usually a carried-over estimate), no_trend.
`drought_impact` = anomaly <= -0.15 with no flood / pest cause and good
quality; NaN where it cannot be judged. Known gap: the four crops miss the
rain-fed millet, guar and pulses of Thar and other barani areas, so droughts
that hit only those crops (e.g. Thar 2014-15) are not in these labels.
"""
from __future__ import annotations

import json
import logging
import re

import pandas as pd

from . import config

log = logging.getLogger(__name__)
DROUGHT = -0.15
MIN_AREA_HA = 2000
FLOOD_SHARE = 0.05

# Documented major flood seasons before radar labels start (2017), by
# province. Kharif year; wheat of the following harvest year is affected too
# (late sowing), handled in _season_flags. Sources: NDMA / FFC annual flood
# reports (2010 Indus super flood; 2011 lower Sindh rain floods; 2012
# north Sindh / east Balochistan / south Punjab; 2014 Chenab-Jhelum floods).
FLOOD_SEASONS = {
    2010: ("Khyber Pakhtunkhwa", "Punjab", "Sindh", "Balochistan"),
    2011: ("Sindh",),
    2012: ("Sindh", "Balochistan", "Punjab"),
    2014: ("Punjab",),
}
# Documented pest seasons: (crop, year) -> provinces. 2015 cotton whitefly /
# leaf curl collapse; 2020 desert locust (cotton, and the 2020 wheat harvest
# in Balochistan, Sindh and south Punjab).
PEST_SEASONS = {
    ("cotton", 2015): ("Punjab", "Sindh"),
    ("cotton", 2020): ("Punjab", "Sindh", "Balochistan"),
    ("wheat", 2020): ("Balochistan", "Sindh"),
    # 2022: record monsoon rain and floods; cotton lost to waterlogging,
    # heat and pests even in districts the radar does not show flooded.
    ("cotton", 2022): ("Punjab", "Sindh", "Balochistan", "Khyber Pakhtunkhwa"),
}
LABELS = config.DATA_DIR / "labels"

# GAUL 2015 name -> name in the yield table, where the spelling differs.
ALIASES = {
    "D. I. Khan District": "Dera Ismail Khan",
    "North Waziristan Agency": "North Waziristan",
    "South Waziristan Agency": "South Waziristan",
    "Tribal Area Adj Bannu District": "FR Bannu",
    "Tribal Area Adj D.I.Khan Distt": "FR Dera Ismail Khan",
    "Tribal Area Adj Kohat District": "FR Kohat",
    "Tribal Area Adj Peshawar Distt": "FR Peshawar",
    "Batagram District": "Battagram",
    "Malakand Protected Area": "Malakand",
    "Nawabshah District": "Shaheed Benazirabad",
    "Umer Kot District": "Umarkot",
    "Kech District": "Turbat",
    # Karachi is reported as one division; its districts share those numbers.
    "Malir District": "Karachi",
    "Karachi Central District": "Karachi",
    "Karachi East District": "Karachi",
    "Karachi South District": "Karachi",
    "Karachi West District": "Karachi",
}


def _norm(s: str) -> str:
    return re.sub(r"[^a-z]", "", s.lower().replace("district", ""))


def district_map() -> dict[int, str]:
    y = pd.read_csv(LABELS / "yield_labels.csv")
    names = {_norm(n): n for n in y["district"].unique()}
    grid = json.loads((config.DATA_DIR / "grid" / "districts.json").read_text(encoding="utf-8"))
    out = {}
    for code, gname in grid.items():
        hit = ALIASES.get(gname) or names.get(_norm(gname))
        if hit:
            out[int(code)] = hit
    return out


def _trend(g: pd.DataFrame) -> pd.Series:
    """Median yield of the 3 years either side, without the year itself."""
    yr = g["year"].to_numpy()
    v = g["yield_t_ha"].to_numpy()
    out = []
    for y0 in yr:
        m = (abs(yr - y0) <= 3) & (yr != y0)
        out.append(float(pd.Series(v[m]).median()) if m.sum() >= 4 else float("nan"))
    return pd.Series(out, index=g.index)


def radar_flood_share() -> pd.DataFrame:
    """Per district and Kharif year (2017+): highest share of farmland squares
    flooded (>= 30% water) in any 8-day step, Jun-Nov."""
    import glob
    rows = []
    for code in district_map():
        files = glob.glob(str(config.DATA_DIR / "raw" / "s1_water" / str(code) / "*.parquet"))
        if not files:
            continue
        cols = ["cell_id", "step_start", "s1_flood_share_any", "s1_water_n"]
        s = pd.concat((pd.read_parquet(f, columns=cols) for f in files), ignore_index=True)
        s = s[s["s1_water_n"] > 0]
        t = pd.to_datetime(s["step_start"])
        s = s[t.dt.month.between(6, 11)].assign(year=t.dt.year)
        share = (s.assign(wet=s["s1_flood_share_any"] >= 0.3)
                 .groupby(["year", "step_start"])["wet"].mean().groupby("year").max())
        rows += [(code, int(y), float(v)) for y, v in share.items()]
    return pd.DataFrame(rows, columns=["district_code", "kharif_year", "radar_flood_share"])


def build() -> pd.DataFrame:
    y = pd.read_csv(LABELS / "yield_labels.csv")
    y = y[y["yield_t_ha"] > 0].sort_values(["district", "crop", "year"])
    y = y.drop_duplicates(["district", "crop", "year"], keep="last").reset_index(drop=True)
    y["yield_trend"] = pd.concat([_trend(g) for _, g in y.groupby(["district", "crop"])])
    y["yield_anomaly"] = y["yield_t_ha"] / y["yield_trend"] - 1
    prev = y.groupby(["district", "crop"])["yield_t_ha"].shift(1)
    y["repeated"] = y["yield_t_ha"].eq(prev)
    y["small_area"] = y["area_ha"] < MIN_AREA_HA
    m = pd.DataFrame([(c, n) for c, n in district_map().items()], columns=["district_code", "district"])
    out = m.merge(y, on="district", how="inner")

    # The Kharif season that can flood this crop-year.
    out["kharif_year"] = out["year"] - (out["crop"] == "wheat").astype(int)
    fl = radar_flood_share()
    fl["radar_flood_excess"] = fl["radar_flood_share"] - fl.groupby("district_code")[
        "radar_flood_share"].transform("median")
    out = out.merge(fl, on=["district_code", "kharif_year"], how="left")
    documented = out.apply(lambda r: r["province"] in FLOOD_SEASONS.get(r["kharif_year"], ()), axis=1)
    out["flood"] = documented | (out["radar_flood_excess"] >= FLOOD_SHARE)
    out["pest"] = out.apply(lambda r: r["province"] in PEST_SEASONS.get((r["crop"], r["year"]), ()),
                            axis=1)
    out["cause"] = "none"
    out.loc[out["pest"], "cause"] = "pest"
    out.loc[out["flood"], "cause"] = "flood"
    bad = out["small_area"] | out["repeated"] | out["yield_anomaly"].isna()
    low = out["yield_anomaly"] <= DROUGHT
    out["drought_impact"] = low.astype("float").where(~bad & ~(low & (out["cause"] != "none")))
    return out[["district_code", "district", "province", "crop", "year", "area_ha", "production_t",
                "yield_t_ha", "yield_trend", "yield_anomaly", "small_area", "repeated",
                "radar_flood_share", "radar_flood_excess", "flood", "pest", "cause", "drought_impact"]]


def main():
    df = build()
    df.to_parquet(LABELS / "yields_by_district.parquet", index=False)
    log.info("%d rows, %d of our districts, years %d-%d; drought_impact usable %d, positive %d",
             len(df), df.district_code.nunique(), df.year.min(), df.year.max(),
             df["drought_impact"].notna().sum(), int(df["drought_impact"].sum()))


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    main()
