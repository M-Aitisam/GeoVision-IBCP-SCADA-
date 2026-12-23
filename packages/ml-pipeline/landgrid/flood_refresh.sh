#!/usr/bin/env bash
# Issue today's land-level flood nowcast and publish it to Supabase.
#
# Meant to run once a day (more often adds nothing: IMERG and GFS update
# daily). Safe to re-run: every step skips or replaces its own output only.
#
#   bash landgrid/flood_refresh.sh            (from packages/ml-pipeline)
#   ISSUE=2026-08-21 bash landgrid/flood_refresh.sh   (a chosen issue date)
#
# Steps
#   1. daily IMERG rain for this year (rain to two days ago)
#   2. newest Sentinel-1 radar water pieces (this year)
#   3. upstream mountain basins (the current year is always refetched)
#   4. predict every 1 km farmland square (GFS run of yesterday) and publish
# The model is not retrained here.
set -euo pipefail
cd "$(dirname "$0")/.."
PY=${PY:-D:/IBCP-SCADA-data/.venv/Scripts/python.exe}
LOGS=${LANDGRID_DATA:-D:/IBCP-SCADA-data/landgrid}/logs
mkdir -p "$LOGS"
STAMP=$(date +%Y%m%d_%H%M)
LOG="$LOGS/flood_refresh_$STAMP.log"
export PYTHONPATH=.
THIS=$(date +%Y)
ISSUE=${ISSUE:-$(date +%F)}

step() { echo "$(date '+%F %T') == $*" | tee -a "$LOG"; }

step "1/4 daily rain ($THIS)"
"$PY" -W ignore -u -m landgrid.rain_daily --years "$THIS" >> "$LOG" 2>&1
step "2/4 radar water ($THIS)"
"$PY" -W ignore -u -m landgrid.fetch --datasets s1_water --years "$THIS" \
  --workers "${WORKERS:-2}" >> "$LOG" 2>&1
step "3/4 upstream basins"
"$PY" -W ignore -u -m landgrid.extras upstream >> "$LOG" 2>&1
step "4/4 nowcast for $ISSUE and publish"
"$PY" -W ignore -u -m landgrid.flood_publish --issued-on "$ISSUE" >> "$LOG" 2>&1
step "done; log: $LOG"
