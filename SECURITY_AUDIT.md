# SECURITY_AUDIT.md — IBCP-SCADA / GeoVision AI

**Scope:** `packages/backend` (FastAPI) + `packages/dashboard` (Next.js, `output: 'export'`)
**Date:** 2026-10-16 · **Commit:** `d323cdd` · **Audited by:** Claude (Part 1 of 4-week plan)

---

## 0. Headline: the brief is out of date

The task brief lists eleven "known problems reported by the team". **Eight of them are already
fixed in the committed code**, several with better engineering than the brief asks for. Someone on
this project did a serious security pass already — the code is full of comments explaining *why* a
weaker approach was rejected (passlib dropped over the bcrypt 4.1 incompatibility, python-jose
dropped over CVE-2024-33663, `_create_google_user` deliberately deleted so it "cannot be quietly
re-wired").

Telling you the audit found eleven critical holes would be the easy answer. It would also be wrong,
and it would waste a week of the four you have left. **Week 1 as planned in the brief is roughly two
days of real work.** The rest of that week is better spent on Part 2.

What follows is honest in both directions: §1 is what is genuinely broken, §2 is what the brief
claimed was broken and is not — with file/line proof, because you will need that proof when an
examiner asks.

### Findings at a glance

| ID | Severity | Issue | File |
|----|----------|-------|------|
| S-01 | **P0** | Any admin can create admins, demote the last admin, and lock everyone out | `auth.py:599` |
| S-02 | **P1** | No rate limiting on any auth endpoint | *(absent)* |
| S-03 | **P1** | CORS accepts **any** `*.vercel.app` origin with credentials | `config.py:53` |
| S-04 | **P1** | `/docs` + `/openapi.json` default to **enabled** | `config.py:55` |
| S-05 | **P1** | Register page is linked from login but the endpoint always 403s | `login/page.tsx:69` |
| S-06 | **P2** | Password policy is length-only (8 chars, no complexity) | `auth.py:58` |
| S-07 | **P2** | Logout is a no-op; no token revocation | `auth.py:439` |
| S-08 | **P2** | `role` column has no DB-level CHECK constraint | `models.py:40` |
| S-09 | **P2** | `zod` + `react-hook-form` are dependencies but never imported | `package.json:32,37` |

Nothing here is a remote-code-execution or data-breach class bug. S-01 is the only one I would call
genuinely serious, and it is serious because it is a **self-inflicted lockout risk during your demo**
as much as a security hole.

---

## 1. Real findings

### S-01 — No role hierarchy: privilege escalation and permanent lockout · **P0**

**Files:** `packages/backend/app/api/v1/endpoints/auth.py:599-636`, `app/core/deps.py:78-79`

Three distinct problems in one endpoint, `PUT /auth/users/{user_id}/role`:

1. **Any admin can mint another admin.** `RoleAssignmentRequest` accepts `role: "admin"`, and the
   only gate is `require_admin`. There is no `super_admin` tier — `deps.py:79` is literally
   `require_admin = require_roles("admin")`. This is exactly what the brief describes, and it is the
   one item on the team's list that is fully correct.

2. **The last admin can be demoted — and the lockout is unrecoverable.** `set_user_status`
   (`auth.py:566-576`) carefully refuses to *disable* the last active admin. `assign_role` has **no
   equivalent guard**. Demoting the final admin to `viewer` is permitted, and every route back in is
   `require_admin`. Recovery requires shell access to re-run `scripts/create_admin.py`. If this
   happens on a demo laptop twenty minutes before your presentation, you are finished.

3. **Self-demotion is only a frontend warning.** `UserRoles.tsx:73` computes `demotingSelf` and
   renders a caution at line 220-221. The server does not check it at all.

**Failure scenario:** operator-turned-admin opens Admin → Users, changes the only admin account to
`viewer` "to test what viewers see". Every admin route now returns 403 for everyone, permanently.

**Fix** — add a seeded `super_admin` tier and guard the role endpoint:

```python
# auth.py — replace the VALID_ROLES block near line 38
VALID_ROLES = {"super_admin", "admin", "operator", "user", "viewer"}
# Roles a plain admin may hand out. super_admin and admin are not in this set:
# only a super_admin may create a peer administrator.
ADMIN_GRANTABLE_ROLES = {"operator", "user", "viewer"}
```

```python
# deps.py — add beneath require_admin (line 79)
require_super_admin = require_roles("super_admin")
# An admin route must also admit the tier above it.
require_admin = require_roles("super_admin", "admin")
require_operator = require_roles("super_admin", "admin", "operator")
```

```python
# auth.py — inside assign_role, after the 404 check (line ~611)
    if _admin.role != "super_admin":
        if payload.role not in ADMIN_GRANTABLE_ROLES:
            raise HTTPException(
                status_code=403,
                detail="Only a super administrator may grant the admin role",
            )
        if user.role in {"super_admin", "admin"}:
            raise HTTPException(
                status_code=403,
                detail="Only a super administrator may change another administrator's role",
            )

    if user.id == _admin.id and payload.role not in {"super_admin", "admin"}:
        raise HTTPException(
            status_code=400, detail="You cannot remove your own administrator role"
        )

    # Mirrors the last-admin guard in set_user_status, which this endpoint lacked.
    if user.role in {"super_admin", "admin"} and payload.role not in {"super_admin", "admin"}:
        remaining = await db.scalar(
            select(func.count()).select_from(User).where(
                User.role.in_(("super_admin", "admin")),
                User.is_active.is_(True),
                User.id != user_id,
            )
        )
        if not remaining:
            raise HTTPException(
                status_code=400,
                detail="This is the last administrator; promote another first",
            )
```

Also update `set_user_status` (`auth.py:543`) to count both tiers, `CreateUserRequest._known_role`
to reject `super_admin`/`admin` from a non-super-admin caller, and `lib/roles.ts:8-15` to mirror the
new tiers. Seed the single super_admin with
`python scripts/create_admin.py --role super_admin` (the script already takes `--role`).

**Verify:**
```bash
cd packages/backend && pytest tests/test_admin_user_admin.py tests/test_admin_users.py -v
```
**Three cases that could break:** (a) your existing seeded account is `admin`, not `super_admin`, so
after this change *nobody* can grant admin until you re-run the seed script — do that first;
(b) `GET /auth/users` returns `"roles": sorted(VALID_ROLES)` which drives the dropdown at
`UserRoles.tsx:208`, so `super_admin` will appear as a selectable option and needs filtering;
(c) `tests/test_google_authorization.py` asserts on role strings and may need updating.

---

### S-02 — No rate limiting on authentication endpoints · **P1**

**Files:** *absent throughout* — `grep -rniE "rate.?limit|slowapi|limiter" app/` returns only
unrelated hits in `ingestion/gee_client.py` and `notifications/service.py`.

`POST /auth/token`, `POST /auth/register` and `GET /auth/captcha` have no per-IP throttle. The
CAPTCHA at `auth.py:390` is the only brute-force control, and it is a good one — one guess per
challenge, HMAC-stored, never rendered as text (`captcha.py:9-18`). But CAPTCHA issuance itself is
unlimited and free, so the cost per password guess is one OCR solve, not zero. A six-character
alphanumeric stroke-font CAPTCHA is not strong against a modern solver.

Honest caveat: this is much less severe than it would be without the CAPTCHA, and no examiner is
going to run hydra against your demo laptop. It is P1 because it is cheap to fix and because
"what stops brute force?" is a question you *will* be asked.

**Fix** — `slowapi` is the minimal addition (no new service, satisfies the brief's "no new backend
services" rule):

```python
# app/main.py — after the CORS middleware block (line 50)
from slowapi import Limiter, _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded
from slowapi.util import get_remote_address

limiter = Limiter(key_func=get_remote_address)
app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)
```
```python
# auth.py — decorate the two credential endpoints
@router.post("/token")
@limiter.limit("10/minute")
async def login(request: Request, ...):   # `request` is already a parameter
```

Note `login` already takes `request: Request` (line 378), which slowapi requires — no signature
change needed. Add `slowapi>=0.1.9` to `requirements.txt`.

**Verify:** `for i in $(seq 1 12); do curl -s -o /dev/null -w "%{http_code} " -X POST localhost:8000/api/v1/auth/token -d "username=x&password=y"; done` — expect `429` from the 11th.
**Could break:** (a) on Vercel's serverless runtime the in-memory counter resets per cold start, so
this is weaker in production than locally — say so rather than overclaiming it;
(b) `get_remote_address` reads the socket peer, which behind Vercel is the proxy, so **all users
share one bucket** unless you pass a key_func using `_client_ip` from `auth.py:161`; (c) your own
integration tests may trip the limit.

---

### S-03 — CORS accepts any `*.vercel.app` origin, with credentials · **P1**

**File:** `packages/backend/app/core/config.py:53`

```python
CORS_ORIGIN_REGEX: Optional[str] = r"^https://[a-z0-9-]+\.vercel\.app$"
```

combined with `allow_credentials=True` (`main.py:47`). Any attacker can deploy to Vercel in two
minutes and get an origin matching this regex, then make credentialed cross-origin calls to your API.

Real impact is limited: this app puts the JWT in `sessionStorage` and sends it as an `Authorization`
header (`utils/axios.ts:19,54`), not in a cookie, so `allow_credentials` carries nothing an attacker
can ride. But the regex is still wrong, it is a one-line fix, and "we allow every Vercel deployment
on the internet" is a bad sentence to have to say in a viva.

**Fix** — pin to your own deployment's preview pattern:
```python
# config.py:53 — <project> is your Vercel project slug, <team> your account slug
CORS_ORIGIN_REGEX: Optional[str] = r"^https://geovision-[a-z0-9-]+-<team>\.vercel\.app$"
```
**Verify:** `curl -sI -X OPTIONS https://<api>/api/v1/auth/me -H "Origin: https://evil-test.vercel.app" -H "Access-Control-Request-Method: GET" | grep -i access-control-allow-origin` — expect no header.
**Could break:** (a) your real preview URLs stop working if the slug guess is wrong — check an actual
preview URL first; (b) `cors_origin_regex` at `config.py:262-275` appends a localhost alternative
outside production, so test with `ENVIRONMENT=production`; (c) the mobile app, if it sends an Origin.

---

### S-04 — API docs enabled by default · **P1**

**File:** `packages/backend/app/core/config.py:55` — `ENABLE_DOCS: bool = True`

`main.py:33-37` correctly wires `docs_url`/`redoc_url`/`openapi_url` to this flag and the comment
says "disabled in production unless explicitly re-enabled" — but the **default is `True`**, so the
behaviour is the opposite of the comment. Unless someone set `ENABLE_DOCS=false` in the Vercel
environment, your full API surface is published at `/docs`.

**Fix:** `ENABLE_DOCS: bool = False` at `config.py:55`, and set `ENABLE_DOCS=true` in your local
`.env` only. Better still, make it follow the environment:
```python
@model_validator(mode="after")
def _docs_off_in_production(self) -> "Settings":
    if self.is_production:
        object.__setattr__(self, "ENABLE_DOCS", False)
    return self
```
**Verify:** `ENVIRONMENT=production python -c "from app.core.config import settings; print(settings.ENABLE_DOCS)"` → `False`.
**Could break:** (a) you probably *demo* from `/docs` — keep it on locally; (b) any test asserting a
200 from `/openapi.json`; (c) frontend codegen, if you generate a client from the schema.

---

### S-05 — Register page is advertised but permanently broken · **P1**

**Files:** `packages/dashboard/src/app/login/page.tsx:69`, `src/app/register/page.tsx`,
`packages/backend/app/core/config.py:102`

`ALLOW_SELF_REGISTRATION` defaults to `False`, so `POST /auth/register` returns 403 with
"Self-registration is disabled" (`auth.py:301-308`). The login page still renders a
**"Register" link** at line 69, pointing at a full signup form that collects a username, email,
password and CAPTCHA solve, and then fails.

This is the single most likely thing an examiner will click. The backend decision is correct — the
*frontend* never got the memo.

The brief asks whether to remove registration or make it invite-only. **It is already invite-only**
(`POST /auth/users`, admin-provisioned, `auth.py:479`), and Google sign-in refuses any address with
no pre-existing row (`auth.py:785-789` — "the existence of the row is itself the approval"). So the
answer is: delete the dead UI, keep the backend as is.

**Fix:** remove the `<Link href="/register">` block at `login/page.tsx:64-72`, delete
`src/app/register/page.tsx`, and drop the `register` method from `AuthContext.tsx:163`. Keep the
backend endpoint — it is correctly closed and gated, and `tests/test_api_auth.py` covers it.
**Verify:** `cd packages/dashboard && npm run build && npx vitest run` — the build must not resolve
`/register`, and `src/app/login/auth.test.tsx` will need its `register` mock removed (it currently
mocks it at line 12-16).
**Could break:** (a) `auth.test.tsx` mocks `register` and has a modified-but-uncommitted trailing
comma right now — reconcile before deleting; (b) `trailingSlash: true` means any hardcoded
`/register/` elsewhere 404s at export time; (c) if you later want open signup for the demo, you now
have to flip a flag *and* restore UI.

---

### S-06 — Password policy is length-only · **P2**

**File:** `packages/backend/app/api/v1/endpoints/auth.py:58`

`password: str = Field(min_length=8, max_length=128)` plus a byte-ceiling validator for bcrypt
(`auth.py:61-75`). `password1` and `12345678` are both accepted. Hashing itself is correct —
bcrypt at cost 12 (`security.py:27`), which is a current, defensible figure.

**Fix** — add a complexity validator to `RegisterRequest`:
```python
    @field_validator("password")
    @classmethod
    def _has_some_complexity(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return v
        classes = sum(
            bool(set(v) & set(c))
            for c in (string.ascii_lowercase, string.ascii_uppercase, string.digits)
        )
        if classes < 3:
            raise ValueError(
                "password must mix lower case, upper case and digits"
            )
        return v
```
Mirror it in `lib/newUser.ts:57` (`validateNewUser`) so the admin form catches it client-side too.
**Verify:** `pytest tests/test_api_auth.py -k password -v`.
**Could break:** (a) `scripts/create_admin.py:51` enforces its own `MIN_PASSWORD_LENGTH` and will
now disagree with the API unless updated; (b) existing seeded accounts with weak passwords keep
working — this only gates new ones, which is worth stating honestly; (c) `admin.test.tsx:417` uses
`'a-strong-enough-password'`, which has no uppercase or digit and will start failing.

---

### S-07 — Logout does not revoke anything · **P2**

**File:** `packages/backend/app/api/v1/endpoints/auth.py:439-446`

`POST /auth/logout` returns a message and nothing else; the docstring is honest about it. A token
stays valid for its full `ACCESS_TOKEN_EXPIRE_MINUTES` (30, `config.py:48`) after sign-out. There is
no refresh token and no denylist.

**This is partially mitigated and the mitigation is good:** `get_current_user` (`deps.py:49-55`)
re-reads the user row on every single request, so **disabling an account takes effect immediately**
and a role change applies immediately for authorization (the `role` claim in the token is only used
for UI hints). That is a genuinely better design than most student projects ship.

**Recommendation: do not fix this.** A denylist needs a table, a cleanup job and a new migration,
for a 30-minute window on a demo laptop. Spend the time on Part 2 instead. If asked, the answer is:
*"Short-lived tokens with a live database check on every request; we chose immediate deactivation
over a revocation table because deactivation is the case that actually matters operationally."*
That is a defensible engineering answer, not an excuse.

One inaccuracy worth correcting: `UserRoles.tsx:79` tells the user "A role change takes effect at the
user's next sign-in (it is carried in the token)." For authorization this is **wrong** — `deps.py`
reads the role from the database, so it is immediate. Fix the copy; it undersells your own design.

---

### S-08 — `role` has no database-level constraint · **P2**

**File:** `packages/backend/app/db/models.py:40` — `role: Mapped[str] = mapped_column(String(20), default="user")`

Validation is Pydantic-only (`VALID_ROLES`, `auth.py:38`). Any direct SQL write, migration or
Supabase console edit can set `role = 'superuser'` — which then matches no `require_roles` set and
silently locks that user out of everything. Compare `DroughtScore`, which *does* carry
`CheckConstraint` for severity (`models.py:172-176`) — the pattern is established, just not applied
to users.

**Fix** — the brief permits a small schema addition; this is an `ALTER TABLE`, no new column:
```python
# models.py, in a new __table_args__ on User
__table_args__ = (
    CheckConstraint(
        "role IN ('super_admin','admin','operator','user','viewer')",
        name="ck_user_role",
    ),
)
```
Ship it in the same migration as S-01. **Verify:** `psql -c "UPDATE users SET role='hacker' WHERE username='x'"` must fail.
**Could break:** (a) the migration fails outright if any existing row holds a role outside the set —
`SELECT DISTINCT role FROM users;` first; (b) adding `super_admin` to the constraint and to
`VALID_ROLES` must happen in one deploy, or the constraint rejects your new seed; (c) SQLite-backed
tests enforce CHECK differently from Postgres.

---

### S-09 — `zod` and `react-hook-form` are installed but never used · **P2**

**File:** `packages/dashboard/package.json:32,37`

Both are declared dependencies. `grep -rn "from 'zod'" src/` returns **nothing**; same for
react-hook-form. The brief asks for "proper Zod validation schemas" — worth knowing you are paying
the bundle cost for a library you never imported.

Validation that *does* exist: `lib/newUser.ts` is a hand-written validator that deliberately mirrors
the server rules, with a comment explaining it does not replace them. `register/page.tsx` uses HTML
attributes (`required`, `minLength={8}`) only.

**Recommendation:** `npm uninstall zod react-hook-form`. Do **not** rewrite `newUser.ts` into Zod —
it is tested, it works, and a rewrite buys you nothing an examiner can see. If you prefer to keep
Zod to satisfy a rubric item, convert `newUser.ts` only, and keep its existing test file green.

---

## 2. Claimed problems that are already fixed

Each of these is in the brief as a known defect. Each is wrong. **Learn these — they are your
strongest material in the viva**, because "we considered that and here is the code" beats any
feature you could add in the time remaining.

| # | Brief claims | Reality | Proof |
|---|---|---|---|
| 1 | Registration not needed / should be invite-only | **Already closed by default.** `ALLOW_SELF_REGISTRATION=False`; provisioning is admin-only via `POST /auth/users`. Only the dead UI link remains (S-05). | `config.py:102`, `auth.py:301` |
| 3a | Usernames accept `#`, `@`, spaces, emoji | **False.** `pattern=r"^[A-Za-z0-9_.-]+$"`, 3–50 chars, enforced server-side and mirrored client-side. | `auth.py:56`, `newUser.ts:47` |
| 3b | Email accepts `test@test`, garbage | **False.** Pydantic `EmailStr`. | `auth.py:57` |
| 3c | No length limits | **False.** Every field is bounded: username 50, email 255, full_name 255, password 8–128 **and** a bcrypt 72-*byte* ceiling that correctly counts bytes, not characters, so Urdu/emoji passwords cannot silently truncate. | `auth.py:56-75`, `security.py:23-53` |
| 3d | No XSS sanitization | **Not applicable, and handled where it is.** React escapes by default; there is no `dangerouslySetInnerHTML` in the codebase. The one place raw HTML is built — the welcome email — uses `html.escape` on every interpolated value. | `auth.py:259-269` |
| 3e | SQL injection unchecked | **Clean.** SQLAlchemy ORM throughout; no f-string or `.format()` reaches a `text()` call anywhere in `app/`. | verified by grep |
| 4 | Verify password hashing | **bcrypt, cost 12, via the `bcrypt` package directly.** passlib was deliberately dropped (it reads `bcrypt.__about__.__version__`, removed in bcrypt 4.1). Min length 8 — see S-06 for the one real gap. | `security.py:27,55` |
| 5 | Verify JWT expiry/algorithm | **HS256 pinned at decode**, so a token cannot request `alg: none`; 30-minute expiry; `SECRET_KEY` refused at startup in production if it is the placeholder or under 32 chars. No refresh/revocation — see S-07. | `security.py:84-90`, `config.py:241-255` |
| 6 | Verify rate limiting | **Genuinely missing — see S-02.** |  |
| 7 | Verify CAPTCHA | **Present and well built.** Self-hosted SVG stroke-font CAPTCHA: the answer is never sent to the browser as text, only an HMAC is stored, the challenge is deleted on first attempt (right or wrong) so there is exactly one guess, 5-minute TTL, and no bypass flag exists. It gates `/token`, `/register` **and** Google sign-in. | `captcha.py:9-18`, `auth.py:390,680` |
| 8 | Verify CORS not `*` | **Not `*`** — explicit origin list plus regex. The regex is too broad though — see S-03. | `main.py:40-50` |
| 9 | CSRF / session fixation | **OAuth CSRF handled properly:** single-use `state` with 5-min TTL, consumed on use (`auth.py:720-725`); the JWT is never put in a redirect URL — a one-time 60-second `ExchangeCode` is used instead. Classic CSRF does not apply: auth is a bearer header, not a cookie. | `auth.py:704-725,833-844` |
| 10 | Secrets in frontend bundle | **Clean.** The only `NEXT_PUBLIC_` variable in the entire dashboard is `NEXT_PUBLIC_API_URL`; `.env.production` contains one line, `NEXT_PUBLIC_API_URL=/api/v1`. No tracked `.env` with real secrets. | `axios.ts:5` |
| 11 | File upload validation | **No upload endpoints exist.** `UploadFile` appears nowhere in `app/`. Not applicable. | verified by grep |

Three more things the code does that the brief never asked for, and that are worth a slide:

- **Username enumeration is closed.** A missing user still pays a bcrypt verify against a
  precomputed dummy hash, so wrong-user and wrong-password take the same time (`auth.py:394-397`).
- **Failed logins are audited without ever storing the typed username** — because people type
  passwords into the username box (`auth.py:398-401`, `models.py:86-92`).
- **Google sign-in fails closed.** If the authorization lookup raises, the attempt is refused rather
  than allowed: "a database blip must never become an open door" (`auth.py:777-783`).

---

## 3. Revised Week 1

The brief's Week 1 is seven days. The real work is about two.

| Day | Work | Files |
|-----|------|-------|
| 1 | **S-01** role hierarchy + lockout guards + migration (with S-08 constraint) | `auth.py`, `deps.py`, `models.py`, new migration, `lib/roles.ts`, `UserRoles.tsx` |
| 1 | Re-seed super_admin, run `pytest tests/test_admin*.py` | `scripts/create_admin.py` |
| 2 | **S-05** delete register UI · **S-03** CORS regex · **S-04** docs default | `login/page.tsx`, `register/`, `AuthContext.tsx`, `config.py` |
| 2 | **S-02** slowapi on `/token` and `/register` | `main.py`, `auth.py`, `requirements.txt` |
| 3 (half) | **S-06** password complexity · **S-09** drop unused deps · fix the misleading role-change copy | `auth.py`, `newUser.ts`, `package.json`, `UserRoles.tsx` |
| 3 (half) | Write the viva defence from §2 — this is not optional, it is your highest-value deliverable | presentation |

**Days 4–7 of Week 1 should go to Part 2 (UI/UX).** That is where your remaining risk actually is:
the security story is already strong and mostly just needs to be *told*, while the UI is the thing
an examiner forms an opinion about in the first ten seconds.

---

## 4. Housekeeping

Two uncommitted changes in the working tree, both cosmetic and both probably accidental:

- `packages/dashboard/src/app/register/page.tsx:138` — a stray blank line inside the email `<input>` props.
- `packages/dashboard/src/app/login/auth.test.tsx:15` — a removed trailing comma.

Neither has any effect. Revert both (`git checkout -- packages/dashboard/src/app/login/auth.test.tsx`)
before starting S-05, since that work deletes one of these files anyway.
