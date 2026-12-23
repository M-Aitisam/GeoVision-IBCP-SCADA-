#!/usr/bin/env bash
# Download everything needed for land-level drought and flood, all districts.
# Safe to re-run at any time: finished work is skipped.
#
#   bash landgrid/run_all.sh            (from packages/ml-pipeline)
#
# Order: farmland grid -> fixed land facts -> 8-day data, required datasets
# only, most important first (2 requests at a time; WORKERS=1 to slow down).
# Logs go to $LANDGRID_DATA/logs (default D:).
set -u
cd "$(dirname "$0")/.."
PY="${PY:-D:/IBCP-SCADA-data/.venv/Scripts/python.exe}"
LOGS="${LANDGRID_DATA:-D:/IBCP-SCADA-data/landgrid}/logs"
mkdir -p "$LOGS"
STAMP=$(date +%Y%m%d_%H%M)
export PYTHONPATH=.

# Drought core, flood core, then the 10-20 m Sentinel layers.
DATASETS="chirps era5 modis_veg modis_lst modis_et rain_extremes era5_runoff s1_water sentinel2"

"$PY" -u -m landgrid.grid >> "$LOGS/all_grid_$STAMP.log" 2>&1
"$PY" -u -m landgrid.land >> "$LOGS/all_land_$STAMP.log" 2>&1
"$PY" -u -m landgrid.extras >> "$LOGS/all_extras_$STAMP.log" 2>&1
"$PY" -u -m landgrid.canals >> "$LOGS/all_extras_$STAMP.log" 2>&1
"$PY" -u -m landgrid.labels >> "$LOGS/all_extras_$STAMP.log" 2>&1
"$PY" -u -m landgrid.fetch --datasets $DATASETS --workers "${WORKERS:-2}" >> "$LOGS/all_fetch_$STAMP.log" 2>&1
echo "run_all finished $(date)"
