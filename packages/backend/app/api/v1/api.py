# packages/backend/app/api/v1/api.py
from fastapi import APIRouter
from .endpoints import (
    admin_overview,
    admin_settings,
    auth,
    drought,
    events,
    field_operations,
    field_reports,
    flood,
    geovision,
    ingestion,
    intelligence,
    landgrid_drought,
    landgrid_flood,
    ml,
    ml_admin,
    ml_predict,
    notifications,
    officer,
    soil,
)

api_router = APIRouter()

api_router.include_router(auth.router, prefix="/auth", tags=["Authentication"])
api_router.include_router(
    admin_settings.router, prefix="/admin/settings", tags=["Administration Settings"]
)
api_router.include_router(admin_overview.router, prefix="/admin", tags=["Administration"])
api_router.include_router(geovision.router, prefix="/geovision", tags=["GeoVision"])
api_router.include_router(
    ingestion.router, prefix="/ingestion", tags=["Ingestion"]
)
api_router.include_router(
    intelligence.router, prefix="/intelligence", tags=["Intelligence"]
)
api_router.include_router(events.router, prefix="/events", tags=["Hazard Events"])
api_router.include_router(
    field_reports.router, prefix="/field", tags=["Field Verification"]
)
# Field officer dashboard: the only routes an officer's token reaches (see
# app.core.deps.field_officer_may_call), every one scoped to assigned districts.
api_router.include_router(officer.router, prefix="/officer", tags=["Field Officer"])
# Field operations: officer side under /officer/ops (inside the officer token's
# allowlist), administrator side under /field-ops.
api_router.include_router(
    field_operations.officer_router, prefix="/officer/ops", tags=["Field Operations (officer)"]
)
api_router.include_router(
    field_operations.admin_router, prefix="/field-ops", tags=["Field Operations (admin)"]
)
api_router.include_router(flood.router, prefix="/flood", tags=["Flood SCADA"])
api_router.include_router(soil.router, prefix="/soil", tags=["Soil Monitoring"])
api_router.include_router(ml.router, prefix="/ml", tags=["ML Prediction"])
api_router.include_router(ml_predict.router, prefix="/ml", tags=["ML Prediction"])
api_router.include_router(ml_admin.router, prefix="/ml/admin", tags=["ML Administration"])
api_router.include_router(
    notifications.router, prefix="/notifications", tags=["Alert Notifications"]
)
api_router.include_router(
    drought.router, prefix="/features/drought", tags=["Drought Index"]
)
# Land-level (1 km) drought: same router for the admin/operator side and the
# field officer side (officer tokens only reach /officer/*); both are scoped
# to the caller's districts.
api_router.include_router(
    landgrid_drought.router, prefix="/features/landgrid-drought", tags=["Land Drought"]
)
api_router.include_router(
    landgrid_drought.router, prefix="/officer/landgrid-drought", tags=["Land Drought (officer)"]
)
# Land-level (1 km) flood nowcast: same pattern as land drought.
api_router.include_router(
    landgrid_flood.router, prefix="/features/landgrid-flood", tags=["Land Flood"]
)
api_router.include_router(
    landgrid_flood.router, prefix="/officer/landgrid-flood", tags=["Land Flood (officer)"]
)
