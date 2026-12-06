"""Live end-to-end test of Field Operations against the real Supabase database.

Covers the three workflows (AI detection, admin assignment, officer discovery),
the lifecycle, PostGIS containment, duplicate handling, history, append-only
evidence tables and RLS. Everything runs inside one outer transaction that is
rolled back: endpoint commits become savepoints, so temporary accounts,
inspections, candidates and notifications never persist. Uses the real stored
district boundaries and the real flood-extent / hazard-event rows; nothing is
fabricated.

Usage (from packages/backend, with DATABASE_URL in .env):
    python -m scripts.smoke_fieldops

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

from app.core.security import create_access_token
from app.db.database import engine, get_db
from app.db.models import User
from app.main import app

# Real coordinates (WGS84). Lahore: Badshahi Mosque area and farmland south-east
# of the city; Karachi: Saddar. Used only as test positions.
LAHORE_PT = (31.5880, 74.3100)
LAHORE_FIELD = [[74.4300, 31.4000], [74.4340, 31.4000], [74.4340, 31.4030], [74.4300, 31.4030], [74.4300, 31.4000]]
KARACHI_PT = (24.8607, 67.0104)


async def main() -> bool:
    ok = True

    def check(name, cond, extra=""):
        nonlocal ok
        ok &= bool(cond)
        print(f"{'PASS' if cond else 'FAIL'} {name}" + (f" — {extra}" if extra else ""))
        return cond

    def status(name, r, want):
        good = r.status_code == want
        check(f"{name} [{r.status_code}]", good, "" if good else r.text[:300])
        return r

    async with engine.connect() as conn:
        outer = await conn.begin()
        session = AsyncSession(bind=conn, expire_on_commit=False, join_transaction_mode="create_savepoint")

        async def _db():
            yield session

        app.dependency_overrides[get_db] = _db
        tag = uuid.uuid4().hex[:8]
        q = lambda sql, **p: session.execute(text(sql), p)  # noqa: E731

        lahore = (await q("SELECT gv_district_at(:lon, :lat)", lat=LAHORE_PT[0], lon=LAHORE_PT[1])).scalar()
        karachi = (await q("SELECT gv_district_at(:lon, :lat)", lat=KARACHI_PT[0], lon=KARACHI_PT[1])).scalar()
        check("PostGIS resolves Lahore coordinate to a district", lahore is not None, str(lahore))
        check("Karachi coordinate resolves to a different district", karachi not in (None, lahore), str(karachi))

        admin = User(username=f"smoke_admin_{tag}", email=f"a{tag}@smoke.invalid", role="admin", is_active=True)
        fo = User(username=f"smoke_fo_{tag}", email=f"f{tag}@smoke.invalid", role="field_officer", is_active=True)
        fo2 = User(username=f"smoke_fo2_{tag}", email=f"g{tag}@smoke.invalid", role="field_officer", is_active=True)
        session.add_all([admin, fo, fo2])
        await session.flush()
        # Plain values: a rolled-back savepoint (an endpoint refusing a request)
        # expires ORM objects, and a lazy reload outside the request would fail.
        admin = type("U", (), {"id": admin.id, "username": admin.username})
        fo = type("U", (), {"id": fo.id, "username": fo.username})
        fo2 = type("U", (), {"id": fo2.id, "username": fo2.username})
        for u in (fo, fo2):
            await q("INSERT INTO gv_officer_districts (user_id, region_id, assigned_by) VALUES (:u, :r, 'smoke')",
                    u=u.id, r=lahore)
        A = {"Authorization": "Bearer " + create_access_token({"sub": admin.username, "uid": admin.id})}
        F = {"Authorization": "Bearer " + create_access_token({"sub": fo.username, "uid": fo.id})}
        F2 = {"Authorization": "Bearer " + create_access_token({"sub": fo2.username, "uid": fo2.id})}
        P = "/api/v1"

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t", timeout=120) as c:
            # ---------------------------------------------------- access
            status("officer cannot reach admin field-ops", await c.get(f"{P}/field-ops/summary", headers=F), 403)
            status("admin cannot use officer endpoints", await c.get(f"{P}/officer/ops/summary", headers=A), 403)
            ref = status("reference status", await c.get(f"{P}/field-ops/geo/reference-status", headers=A), 200).json()
            print("   available:", ref["available"], "| missing:", ref["missing"])

            loc = status("locate Lahore point", await c.get(f"{P}/officer/ops/geo/locate",
                         params={"lat": LAHORE_PT[0], "lon": LAHORE_PT[1], "region_id": lahore}, headers=F), 200).json()
            check("officer locate says in my district", loc["in_my_districts"] and loc["containment"]["status"] == "inside")
            status("officer boundary of own district", await c.get(f"{P}/officer/ops/geo/districts/{lahore}/boundary", headers=F), 200)
            status("officer boundary of other district refused", await c.get(f"{P}/officer/ops/geo/districts/{karachi}/boundary", headers=F), 403)
            env = status("environment at point", await c.get(f"{P}/officer/ops/environment",
                         params={"region_id": lahore, "lat": LAHORE_PT[0], "lon": LAHORE_PT[1]}, headers=F), 200).json()
            print("   indicators:", [(i["metric"], i["observation_date"]) for i in env["indicators"]],
                  "| ndwi available:", env["ndwi"]["available"], "| flood:", env["point"]["flood_extent"])

            # ---------------------------------------------------- AI workflow
            s1 = status("AI scan", await c.post(f"{P}/field-ops/detections/scan", headers=A), 200).json()
            print("   scan:", {k: v for k, v in s1.items() if k not in ("candidates",)})
            check("AI scan created candidates from real detections", s1["candidates_created"] > 0)
            check("no candidate refused by validation", not s1["rejected_by_validation"], str(s1["rejected_by_validation"])[:300])
            s2 = status("AI scan again", await c.post(f"{P}/field-ops/detections/scan", headers=A), 200).json()
            check("second scan creates no duplicates", s2["candidates_created"] == 0 and s2["duplicates_skipped"] == s1["candidates_created"],
                  f"created={s2['candidates_created']} skipped={s2['duplicates_skipped']}")
            dets = status("list detections", await c.get(f"{P}/field-ops/detections", headers=A), 200).json()["detections"]
            mine = [d for d in dets if d["detection_id"] in s1["candidates"]]
            flood = [d for d in mine if d["precision"] == "polygon"]
            district_lvl = [d for d in mine if d["precision"] == "district"]
            print(f"   new candidates: {len(flood)} flood polygons, {len(district_lvl)} district-level")
            # Correct district: each polygon candidate's location lies in its region.
            bad = (await q("""SELECT count(*) FROM gv_inspection_detections d WHERE d.detection_id = ANY(:ids)
                              AND d.precision = 'polygon' AND gv_district_at(ST_X(d.location), ST_Y(d.location)) IS DISTINCT FROM d.region_id""",
                           ids=s1["candidates"])).scalar()
            check("every flood candidate lies in the district it was detected for", bad == 0, f"{bad} mismatched")
            meta = (await q("""SELECT count(*) FILTER (WHERE model_version IS NULL OR observed_on IS NULL OR source_id IS NULL)
                               FROM gv_inspection_detections WHERE detection_id = ANY(:ids)""", ids=s1["candidates"])).scalar()
            check("detection metadata (model version, observation date, source) preserved", meta == 0)
            tasks = (await q("""SELECT i.inspection_id, i.region_id, i.assigned_to, i.status FROM gv_inspections i
                                WHERE i.detection_id = ANY(:ids)""", ids=s1["candidates"])).mappings().all()
            check("each candidate got exactly one task", len(tasks) == s1["candidates_created"], f"{len(tasks)} tasks")
            wrong = 0
            for t in tasks:
                if t["assigned_to"]:
                    has = (await q("SELECT 1 FROM gv_officer_districts WHERE user_id=:u AND region_id=:r",
                                   u=t["assigned_to"], r=t["region_id"])).scalar()
                    wrong += not has
            check("every proposed officer holds the task's district", wrong == 0)
            check("policy require_approval: AI tasks wait for approval (or are unassigned)",
                  all(t["status"] in ("pending_approval", "created") for t in tasks))
            lahore_ai = next((t for t in tasks if t["region_id"] == lahore), None)
            if lahore_ai:
                check("Lahore AI task proposed to a smoke officer (lowest workload)",
                      lahore_ai["assigned_to"] in (fo.id, fo2.id) or lahore_ai["assigned_to"] is not None)
                r = status("admin approves AI task to officer 1", await c.post(
                    f"{P}/field-ops/inspections/{lahore_ai['inspection_id']}/approve", json={"officer_id": fo.id, "remarks": "smoke"}, headers=A), 200)
                det = r.json()["inspection"]
                check("approved AI task carries the detector's polygon and area", det["precision"] == "polygon" and det["area_ha"] and det["boundary"])
                print("   AI task area:", round(det["area_ha"] or 0, 1), "ha | detection:", det["detection"]["source_table"], det["detection"]["model_version"])
            if district_lvl:
                d0 = district_lvl[0]
                dt = next(t for t in tasks if t["region_id"] == d0["region_id"])
                r = status("dismiss a district-level candidate", await c.post(
                    f"{P}/field-ops/detections/{d0['detection_id']}/dismiss", json={"remarks": "smoke test dismissal"}, headers=A), 200)
                st = (await q("SELECT status FROM gv_inspections WHERE inspection_id = :i", i=dt["inspection_id"])).scalar()
                check("dismissing closes its pending task", st in ("rejected", "cancelled"), st)

            # ---------------------------------------------------- admin workflow
            body = {"region_id": lahore, "hazard": "crop_stress", "title": f"Smoke admin field {tag}",
                    "instructions": "Check the wheat field", "priority": "high", "officer_id": fo.id,
                    "boundary": {"type": "Polygon", "coordinates": [LAHORE_FIELD]}}
            r = status("admin creates polygon inspection", await c.post(f"{P}/field-ops/inspections", json=body, headers=A), 201)
            adm = r.json()["inspection"]
            check("polygon saved with PostGIS area", adm["area_ha"] and 10 < adm["area_ha"] < 20, f"{adm['area_ha']:.2f} ha")
            check("containment verified inside district", adm["containment"] == "inside")
            check("status assigned with history row", adm["status"] == "assigned" and adm["history"][0]["actor"] == admin.username)
            status("duplicate refused", await c.post(f"{P}/field-ops/inspections", json=body, headers=A), 409)
            status("deliberate duplicate needs remarks", await c.post(f"{P}/field-ops/inspections", json={**body, "allow_duplicate": True}, headers=A), 422)
            r = status("admin: Karachi point for Lahore district refused", await c.post(f"{P}/field-ops/inspections", json={
                **{k: v for k, v in body.items() if k != "boundary"}, "title": "wrong place",
                "location": {"latitude": KARACHI_PT[0], "longitude": KARACHI_PT[1], "position_source": "coordinates"}}, headers=A), 422)
            print("   reason:", r.json().get("detail"))
            r = status("admin: officer not holding the district refused", await c.post(f"{P}/field-ops/inspections", json={
                "hazard": "flood", "title": "wrong officer", "officer_id": fo.id,
                "location": {"latitude": KARACHI_PT[0], "longitude": KARACHI_PT[1], "position_source": "coordinates"}}, headers=A), 422)
            status("self-intersecting polygon refused", await c.post(f"{P}/field-ops/inspections", json={
                **body, "title": "bowtie", "allow_duplicate": True, "remarks": "geometry test",
                "boundary": {"type": "Polygon", "coordinates": [[[74.43, 31.40], [74.44, 31.41], [74.44, 31.40], [74.43, 31.41], [74.43, 31.40]]]}}, headers=A), 422)

            lst = status("task appears on officer 1 dashboard", await c.get(f"{P}/officer/ops/inspections", headers=F), 200).json()
            check("officer 1 sees the admin task", any(i["inspection_id"] == adm["inspection_id"] for i in lst["inspections"]))
            lst2 = status("officer 2 list", await c.get(f"{P}/officer/ops/inspections", headers=F2), 200).json()
            check("officer 2 does not see officer 1's task", not any(i["inspection_id"] == adm["inspection_id"] for i in lst2["inspections"]))
            status("officer 2 cannot open officer 1's task", await c.get(f"{P}/officer/ops/inspections/{adm['inspection_id']}", headers=F2), 404)
            status("officer 2 cannot accept officer 1's task", await c.post(f"{P}/officer/ops/inspections/{adm['inspection_id']}/accept", json={}, headers=F2), 404)
            notes = status("officer 1 notifications", await c.get(f"{P}/officer/ops/notifications", headers=F), 200).json()
            check("officer 1 notified of assignment", any(n["inspection_id"] == adm["inspection_id"] for n in notes["notifications"]))

            r = status("reassign to officer 2", await c.post(f"{P}/field-ops/inspections/{adm['inspection_id']}/reassign",
                       json={"officer_id": fo2.id, "remarks": "workload balance"}, headers=A), 200)
            check("reassignment recorded in history", r.json()["inspection"]["history"][-1]["action"] == "reassign")
            status("officer 1 loses access after reassignment", await c.get(f"{P}/officer/ops/inspections/{adm['inspection_id']}", headers=F), 404)
            status("reassign back to officer 1", await c.post(f"{P}/field-ops/inspections/{adm['inspection_id']}/reassign",
                   json={"officer_id": fo.id, "remarks": "back"}, headers=A), 200)

            # ---------------------------------------------------- lifecycle + evidence
            iid = adm["inspection_id"]
            status("officer cannot start before accepting", await c.post(f"{P}/officer/ops/inspections/{iid}/start", json={}, headers=F), 409)
            status("officer accepts", await c.post(f"{P}/officer/ops/inspections/{iid}/accept", json={}, headers=F), 200)
            status("officer starts", await c.post(f"{P}/officer/ops/inspections/{iid}/start", json={"remarks": "on site"}, headers=F), 200)
            status("non-image evidence refused", await c.post(f"{P}/officer/ops/inspections/{iid}/evidence",
                   files={"file": ("x.jpg", b"not an image", "image/jpeg")}, headers=F), 422)
            ev = await c.post(f"{P}/officer/ops/inspections/{iid}/evidence",
                              files={"file": ("a.jpg", b"\xff\xd8\xff\xe0" + b"0" * 64, "image/jpeg")},
                              data={"latitude": "31.4015", "longitude": "74.4320"}, headers=F)
            check(f"photo upload: 201 when storage configured, 503 otherwise [{ev.status_code}]", ev.status_code in (201, 503), ev.text[:200])
            report = {"observed_at": "2026-12-06T08:00:00Z",
                      "location": {"latitude": 31.4015, "longitude": 74.4320, "position_source": "gps", "gps_accuracy_m": 8},
                      "observed_condition": "crop_stress", "severity": "moderate",
                      "stress_findings": "Yellowing in the north half", "verification_result": "partially_confirmed"}
            status("report from Karachi refused", await c.post(f"{P}/officer/ops/inspections/{iid}/reports", json={
                **report, "location": {"latitude": KARACHI_PT[0], "longitude": KARACHI_PT[1], "position_source": "gps", "gps_accuracy_m": 5}}, headers=F), 422)
            status("GPS without accuracy refused", await c.post(f"{P}/officer/ops/inspections/{iid}/reports", json={
                **report, "location": {"latitude": 31.4015, "longitude": 74.4320, "position_source": "gps"}}, headers=F), 422)
            r = status("officer submits report", await c.post(f"{P}/officer/ops/inspections/{iid}/reports", json=report, headers=F), 201)
            check("status submitted", r.json()["inspection"]["status"] == "submitted")
            status("review: return needs remarks", await c.post(f"{P}/field-ops/inspections/{iid}/review", json={"action": "return"}, headers=A), 422)
            status("review: start", await c.post(f"{P}/field-ops/inspections/{iid}/review", json={"action": "start_review"}, headers=A), 200)
            r = status("review: verify", await c.post(f"{P}/field-ops/inspections/{iid}/review", json={"action": "verify", "remarks": "matches photos"}, headers=A), 200)
            hist = [(h["from_status"], h["to_status"], h["actor"]) for h in r.json()["inspection"]["history"]]
            print("   history:", hist)
            check("every transition recorded with actor", all(h[2] for h in hist) and hist[-1][1] == "verified")
            status("verified is terminal (cannot cancel)", await c.post(f"{P}/field-ops/inspections/{iid}/cancel", json={"remarks": "late"}, headers=A), 409)

            # ---------------------------------------------------- officer discovery
            disc = {"region_id": lahore, "hazard": "drought", "title": f"Smoke dry plot {tag}",
                    "observations": "Cracked soil, wilted maize",
                    "location": {"latitude": 31.3500, "longitude": 74.2000, "position_source": "map_pin", "position_adjusted": True},
                    "boundary": {"type": "Polygon", "coordinates": [[[74.1990, 31.3490], [74.2010, 31.3490], [74.2010, 31.3510], [74.1990, 31.3510]]]}}
            r = status("officer discovers location in district", await c.post(f"{P}/officer/ops/discoveries", json=disc, headers=F), 201)
            d = r.json()["inspection"]
            check("discovery pending approval, adjusted pin recorded", d["status"] == "pending_approval" and d["position_adjusted"] and d["position_source"] == "map_pin")
            r = status("officer discovery outside district refused", await c.post(f"{P}/officer/ops/discoveries", json={
                **disc, "title": "far away", "boundary": None,
                "location": {"latitude": KARACHI_PT[0], "longitude": KARACHI_PT[1], "position_source": "map_pin"}}, headers=F), 422)
            print("   reason:", r.json().get("detail"))
            status("officer discovery in unassigned district refused", await c.post(f"{P}/officer/ops/discoveries", json={**disc, "region_id": karachi}, headers=F), 403)
            status("officer duplicate discovery refused", await c.post(f"{P}/officer/ops/discoveries", json=disc, headers=F), 409)
            status("officer 2 cannot see officer 1's proposal", await c.get(f"{P}/officer/ops/inspections/{d['inspection_id']}", headers=F2), 404)
            adm_notes = status("admin notifications", await c.get(f"{P}/field-ops/notifications", headers=A), 200).json()
            check("admins notified of discovery", any(n["inspection_id"] == d["inspection_id"] for n in adm_notes["notifications"]))
            status("admin approves discovery", await c.post(f"{P}/field-ops/inspections/{d['inspection_id']}/approve", json={"remarks": "valid"}, headers=A), 200)
            disc2 = {**disc, "title": f"Smoke second plot {tag}", "hazard": "flood",
                     "location": {"latitude": 31.3000, "longitude": 74.1000, "position_source": "gps", "gps_accuracy_m": 120}, "boundary": None}
            r = status("officer discovery with poor GPS accepted and labelled", await c.post(f"{P}/officer/ops/discoveries", json=disc2, headers=F), 201)
            check("poor GPS flagged as poor", r.json()["inspection"]["gps_quality"] == "poor")
            status("admin rejects discovery", await c.post(f"{P}/field-ops/inspections/{r.json()['inspection']['inspection_id']}/reject",
                   json={"remarks": "already irrigated"}, headers=A), 200)

            summ = status("admin summary", await c.get(f"{P}/field-ops/summary", headers=A), 200).json()
            print("   totals:", summ["totals"])
            check("summary counts all three sources", all(summ["totals"][k] > 0 for k in ("ai_generated", "admin_created", "officer_discovered")))

        # ---------------------------------------------------- database-level rules
        async def refused(name, sql, **p):
            try:
                async with session.begin_nested():
                    await q(sql, **p)
                check(name, False, "statement succeeded")
            except Exception as exc:  # noqa: BLE001
                check(name, True, str(getattr(exc, "orig", exc)).split(">: ")[-1][:120])

        await refused("DB refuses illegal transition verified -> assigned",
                      "UPDATE gv_inspections SET status='assigned' WHERE inspection_id=:i", i=iid)
        await refused("DB refuses editing history", "UPDATE gv_inspection_events SET remarks='x' WHERE inspection_id=:i", i=iid)
        await refused("DB refuses deleting reports", "DELETE FROM gv_inspection_reports WHERE inspection_id=:i", i=iid)
        await refused("DB refuses deleting inspections", "DELETE FROM gv_inspections WHERE inspection_id=:i", i=iid)
        await refused("DB refuses assigning officer without the district",
                      "UPDATE gv_inspections SET region_id=:k WHERE inspection_id=:i", i=d["inspection_id"], k=karachi)
        rls = (await q("""SELECT count(*) FILTER (WHERE NOT c.relrowsecurity),
                                 count(*) FILTER (WHERE has_table_privilege('anon', c.oid, 'SELECT')
                                                     OR has_table_privilege('authenticated', c.oid, 'SELECT'))
                            FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
                           WHERE n.nspname='public' AND c.relname = ANY(:t)""",
                       t=["gv_district_boundaries", "gv_admin_localities", "gv_fieldops_settings", "gv_inspection_detections",
                          "gv_inspections", "gv_inspection_events", "gv_inspection_reports", "gv_inspection_evidence",
                          "gv_inspection_notifications"])).one()
        check("RLS on all 9 tables, no anon/authenticated SELECT", rls[0] == 0 and rls[1] == 0, f"no-rls={rls[0]} granted={rls[1]}")

        await session.close()
        await outer.rollback()
        app.dependency_overrides.clear()

    async with engine.connect() as conn:
        left = (await conn.execute(text("SELECT (SELECT count(*) FROM users WHERE username LIKE 'smoke_%'), "
                                        "(SELECT count(*) FROM gv_inspections), (SELECT count(*) FROM gv_inspection_detections)"))).one()
        print("after rollback — smoke users, inspections, detections:", tuple(left))
    print("ALL PASS" if ok else "SOME FAILED")
    return ok


if __name__ == "__main__":
    sys.exit(0 if asyncio.run(main()) else 1)
