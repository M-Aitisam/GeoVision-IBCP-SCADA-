"""Live smoke test of the officer API against the real Supabase database.

Everything runs inside one outer transaction that is rolled back at the end:
endpoint commits become savepoints, so the temporary admin, officer,
assignment, report and read marks never persist. Prints statuses only, never
response bodies of successful calls or any credential.

Usage (from packages/backend, with DATABASE_URL in .env):
    python -m scripts.smoke_officer

Exit code 0 when every check passes, 1 otherwise.
"""
import asyncio
import sys
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import httpx
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession
from app.main import app
from app.db.database import engine, get_db
from app.db.models import User
from app.core.security import create_access_token

async def main() -> bool:
    async with engine.connect() as conn:
        # If anything below raises, leaving this block closes the connection with
        # the transaction still open, which rolls it back: nothing is kept.
        outer = await conn.begin()
        session = AsyncSession(bind=conn, expire_on_commit=False, join_transaction_mode="create_savepoint")
        async def _db():
            yield session
        app.dependency_overrides[get_db] = _db
        tag = uuid.uuid4().hex[:8]
        admin = User(username=f"smoke_admin_{tag}", email=f"a{tag}@smoke.invalid", role="admin", is_active=True)
        officer = User(username=f"smoke_fo_{tag}", email=f"f{tag}@smoke.invalid", role="field_officer", is_active=True)
        session.add_all([admin, officer]); await session.flush()
        A = {"Authorization": "Bearer " + create_access_token({"sub": admin.username})}
        F = {"Authorization": "Bearer " + create_access_token({"sub": officer.username})}
        rid = (await session.execute(text("select region_id from gv_region_geometry_stats where district ilike 'Lahore%' limit 1"))).scalar()
        other = (await session.execute(text("select region_id from gv_region_geometry_stats where region_id <> :r limit 1"), {"r": rid})).scalar()
        ok = True
        def check(name, r, want):
            nonlocal ok
            good = r.status_code == want
            ok &= good
            print(f"{'PASS' if good else 'FAIL'} {name}: {r.status_code}" + ("" if good else f" {r.text[:200]}"))
            return r
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as c:
            P = "/api/v1"
            check("officer blocked from national hazards", await c.get(f"{P}/intelligence/hazards", headers=F), 403)
            check("admin assigns district", await c.put(f"{P}/officer/admin/assignments/{officer.id}", json={"region_ids": [rid]}, headers=A), 200)
            check("officer cannot assign", await c.put(f"{P}/officer/admin/assignments/{officer.id}", json={"region_ids": [other]}, headers=F), 403)
            me = check("me", await c.get(f"{P}/officer/me", headers=F), 200).json()
            print("   districts:", [d["district"] for d in me["districts"]])
            ov = check("overview", await c.get(f"{P}/officer/overview", headers=F), 200).json()
            d0 = ov["districts"][0]
            print("   hazards ref:", (d0.get("hazards") or {}).get("reference_date"), "| forecast:", "yes" if d0.get("forecast") else d0.get("forecast_note"),
                  "| drought score:", "yes" if d0.get("drought_score") else d0.get("drought_score_note"), "| datasets:", len(d0.get("datasets") or []))
            check("district detail", await c.get(f"{P}/officer/districts/{rid}", headers=F), 200)
            check("other district refused", await c.get(f"{P}/officer/districts/{other}", headers=F), 403)
            ts = check("timeseries", await c.get(f"{P}/officer/districts/{rid}/timeseries", params={"metric": "ndvi"}, headers=F), 200)
            check("hazard history", await c.get(f"{P}/officer/districts/{rid}/hazard-history", headers=F), 200)
            m = check("map", await c.get(f"{P}/officer/map", headers=F), 200).json()
            print("   map regions:", len(m.get("regions") or m.get("boundaries", {}).get("features", []) or []))
            al = check("alerts", await c.get(f"{P}/officer/alerts", params={"state": "all"}, headers=F), 200).json()
            print("   alerts in district (all states):", al["count"], "unread:", al["unread"])
            if al["alerts"]:
                check("mark alert read", await c.post(f"{P}/officer/alerts/{al['alerts'][0]['alert_id']}/read", headers=F), 200)
            check("mark all read", await c.post(f"{P}/officer/alerts/read-all", headers=F), 200)
            body = {"report_kind": "incident", "category": "flood_observation", "title": "Smoke test", "description": "rolled back", "region_id": rid, "severity": "low"}
            rep = check("submit incident", await c.post(f"{P}/officer/reports", json=body, headers=F), 201)
            if rep.status_code == 201:
                rep_id = rep.json()["report"]["report_id"]
                check("report in my list", await c.get(f"{P}/officer/reports", headers=F), 200)
                check("admin sees report in review list", await c.get(f"{P}/field", headers=A), 200)
                check("photo upload (storage unconfigured, expect 503)", await c.post(f"{P}/officer/reports/{rep_id}/photos",
                      files={"file": ("a.jpg", b"\xff\xd8\xff\xe0" + b"0" * 32, "image/jpeg")}, headers=F), 503)
            check("submit to other district refused", await c.post(f"{P}/officer/reports", json={**body, "region_id": other}, headers=F), 403)
        await session.close()
        await outer.rollback()
        app.dependency_overrides.clear()
    async with engine.connect() as conn:
        left = (await conn.execute(text("select count(*) from users where username like 'smoke_%'"))).scalar()
        print("leftover smoke users after rollback:", left)
    print("ALL PASS" if ok else "SOME FAILED")
    return ok


if __name__ == "__main__":
    sys.exit(0 if asyncio.run(main()) else 1)
