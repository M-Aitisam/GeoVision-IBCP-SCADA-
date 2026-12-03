# packages/backend/app/api/v1/api.py
from fastapi import APIRouter
from .endpoints import (
    admin_settings,
    auth,
    building_damage,
    drought,
    events,
    field_reports,
    flood,
    geovision,
    ingestion,
    intelligence,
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
api_router.include_router(geovision.router, prefix="/geovision", tags=["GeoVision"])
api_router.include_router(
    ingestion.router, prefix="/ingestion", tags=["Ingestion"]
)
# Module 9.5 before the general intelligence router; distinct paths, kept
# adjacent so the damage family reads together.
api_router.include_router(
    building_damage.router,
    prefix="/intelligence/damage/buildings",
    tags=["Building Damage (9.5)"],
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
