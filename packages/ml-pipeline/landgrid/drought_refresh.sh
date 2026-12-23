#!/usr/bin/env bash
# Refresh the land-level drought results and publish them to Supabase.
#
# Run after the wheat warning date (end of February) once the February data is
# in Earth Engine (about the first week of March), and again whenever new
# crop-yield labels are added. Safe to re-run: every step skips or replaces
# its own output only.
#
#   bash landgrid/drought_refresh.sh            (from packages/ml-pipeline)
#
# Steps
#   1. download the newest rain / ERA5 / MODIS pieces (this and last year)
#   2. upstream mountain basins (the current year is always refetched)
#   3. Layer A signals for every square (all years, leave-one-year-out)
#   4. district-season table, 5. per-square maps, 6. publish to Supabase
# The model's features and settings are not changed here; the yearly models
# in step 5 are refitted on the same labels, so past results stay the same.
set -euo pipefail
cd "$(dirname "$0")/.."
PY=${PY:-D:/IBCP-SCADA-data/.venv/Scripts/python.exe}
LOGS=${LANDGRID_DATA:-D:/IBCP-SCADA-data/landgrid}/logs
mkdir -p "$LOGS"
STAMP=$(date +%Y%m%d_%H%M)
LOG="$LOGS/drought_refresh_$STAMP.log"
export PYTHONPATH=.
THIS=$(date +%Y); LAST=$((THIS - 1))

step() { echo "$(date '+%F %T') == $*" | tee -a "$LOG"; }

step "1/6 fetch newest pieces ($LAST-$THIS)"
"$PY" -W ignore -u -m landgrid.fetch --datasets chirps era5 modis_veg modis_lst modis_et \
  --years "$LAST" "$THIS" --workers "${WORKERS:-2}" >> "$LOG" 2>&1
step "2/6 upstream basins"
"$PY" -W ignore -u -m landgrid.extras upstream >> "$LOG" 2>&1
step "3/6 drought signals (all districts)"
"$PY" -W ignore -u -m landgrid.drought_signals --force >> "$LOG" 2>&1
step "4/6 district-season table"
"$PY" -W ignore -u -m landgrid.drought_table >> "$LOG" 2>&1
step "5/6 per-square maps"
"$PY" -W ignore -u -m landgrid.drought_map >> "$LOG" 2>&1
step "6/6 publish to Supabase"
"$PY" -W ignore -u -m landgrid.drought_publish >> "$LOG" 2>&1
step "done; log: $LOG"
