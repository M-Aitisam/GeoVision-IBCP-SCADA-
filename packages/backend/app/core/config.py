# packages/backend/app/core/config.py
import warnings
from typing import Optional

from pydantic import ValidationInfo, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

# Placeholder shipped in .env.example. Refused outright when ENVIRONMENT is
# "production" so a deployment cannot inherit a publicly known signing key.
INSECURE_DEFAULT_SECRET = "your-secret-key-change-in-production-12345"


class Settings(BaseSettings):
    ENVIRONMENT: str = "development"

    # Database (async driver — SQLAlchemy's asyncio engine requires
    # postgresql+asyncpg://). Providers (Vercel Postgres, Supabase, Neon, ...)
    # hand out plain postgresql:// / postgres:// URLs, normalised below.
    DATABASE_URL: str = "postgresql+asyncpg://user:password@localhost:5432/ibcp_scada"

    @field_validator("DATABASE_URL")
    @classmethod
    def _use_asyncpg_driver(cls, v: str) -> str:
        for prefix in ("postgresql+asyncpg://", "postgresql+psycopg://"):
            if v.startswith(prefix):
                return v
        if v.startswith("postgres://"):
            v = "postgresql://" + v[len("postgres://") :]
        if v.startswith("postgresql://"):
            v = "postgresql+asyncpg://" + v[len("postgresql://") :]
        # asyncpg rejects libpq-style query params that providers often append.
        if "?" in v and "sslmode=" in v:
            base, _, query = v.partition("?")
            kept = [
                p for p in query.split("&") if not p.startswith(("sslmode=", "channel_binding="))
            ]
            v = f"{base}?{'&'.join(kept)}" if kept else base
        return v

    REDIS_URL: str = "redis://localhost:6379"

    MQTT_BROKER: str = "localhost"
    MQTT_PORT: int = 1883

    # JWT
    SECRET_KEY: str = INSECURE_DEFAULT_SECRET
    ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 30
    # Refresh tokens keep an active session alive past the access token's 30
    # minutes without making the access token itself long-lived. A session ends
    # when its refresh token goes unused for the idle window (nobody has made a
    # request for that long) or reaches the absolute cap, whichever is first.
    REFRESH_TOKEN_IDLE_MINUTES: int = 180
    REFRESH_TOKEN_EXPIRE_DAYS: int = 7

    # CORS. Comma-separated exact origins, plus an optional regex for preview
    # deployments (Starlette matches allow_origins literally, never as globs).
    CORS_ORIGINS: str = "http://localhost:3000,http://127.0.0.1:3000"
    # Preview deployments of THIS project only.
    #
    # This was r"^https://[a-z0-9-]+\.vercel\.app$", which matched every Vercel
    # deployment on the internet — anyone could deploy a site in two minutes and
    # get a matching origin, with allow_credentials=True. The project slug is
    # now required. Override CORS_ORIGIN_REGEX in the environment if the Vercel
    # project is renamed; set it empty to allow no previews at all.
    CORS_ORIGIN_REGEX: Optional[str] = (
        r"^https://ibcp-scada(-[a-z0-9-]+)?\.vercel\.app$"
    )

    # Off unless explicitly enabled. The default was True, which contradicted
    # the comment in main.py and published the whole API surface at /docs on
    # any deployment where nobody had set the variable. Forced off in
    # production regardless — see _docs_off_in_production below.
    ENABLE_DOCS: bool = False

    # Brute-force throttle on the authentication endpoints. Switchable because
    # the test suite drives the same endpoint dozens of times in a second and
    # would otherwise be rate-limiting itself rather than testing anything.
    # Never set this false on a deployment.
    RATE_LIMIT_ENABLED: bool = True
    RATE_LIMIT_LOGIN: str = "10/minute"
    RATE_LIMIT_REGISTER: str = "5/minute"
    RATE_LIMIT_CAPTCHA: str = "20/minute"

    # GEE
    GEE_PROJECT: Optional[str] = None

    # Ingestion control.
    #
    # The API never runs ingestion in-process: the backend deploys as a Vercel
    # serverless function with a seconds-long execution budget, and a backfill
    # runs for hours. Triggering instead dispatches the GitHub Actions workflow
    # that already owns the nightly schedule, so there is one execution path
    # rather than two that can disagree.
    #
    # Unset is a valid state: the trigger endpoints then report that remote
    # dispatch is not configured and hand back the CLI command, which is more
    # useful than a generic 500.
    GITHUB_REPOSITORY: Optional[str] = None  # "owner/repo"
    GITHUB_DISPATCH_TOKEN: Optional[str] = None  # PAT with `actions: write`
    GITHUB_WORKFLOW_FILE: str = "gee-daily-ingestion.yml"
    GITHUB_WORKFLOW_REF: str = "main"
    # Same dispatch mechanism, separate workflow: retraining the drought model
    # is CPU/IO-bound and takes minutes, well outside a Vercel function budget.
    ML_TRAINING_WORKFLOW_FILE: str = "ml-training.yml"
    # Drought forecast model served by /ml/predict*. The artifact is
    # app/services/ml/artifacts/<ML_FORECAST_ARTIFACT>.json, exported by
    # packages/ml-pipeline/serving/export_model.py. ML_FORECAST_ENABLED=false
    # turns the new endpoints off (they answer 503) without a redeploy of
    # anything else; the legacy /ml/predict/drought endpoint is unaffected.
    ML_FORECAST_ENABLED: bool = True
    ML_FORECAST_ARTIFACT: str = "drought_catboost_v2"

    # Google OAuth
    GOOGLE_CLIENT_ID: Optional[str] = None
    GOOGLE_CLIENT_SECRET: Optional[str] = None
    GOOGLE_REDIRECT_URI: str = "http://localhost:8000/api/v1/auth/google/callback"
    FRONTEND_URL: str = "http://localhost:3000"

    # Whether POST /auth/register accepts public self-signup.
    #
    # Default False, because access to this platform is granted by an
    # administrator: a Google account proves identity, not authorisation. With
    # self-signup open, anyone could create their own active account with a
    # password and sign in, which would make the admin-provisioning requirement
    # decorative. Administrators provision accounts through POST /auth/users.
    #
    # Set ALLOW_SELF_REGISTRATION=true to restore open signup. Existing accounts
    # are unaffected either way.
    ALLOW_SELF_REGISTRATION: bool = False

    # ---------------------------------------------------------------
    # Module 9.5 — building-level damage assessment
    # ---------------------------------------------------------------
    # Earth Engine FeatureCollection of building footprints. The project scope
    # names Microsoft Global ML Building Footprints; the community catalog
    # publishes it per country under projects/sat-io/open-datasets/MSBuildings/
    # <Country>. The exact Pakistan path is NOT confirmed — it is checked
    # against Earth Engine before every run (`python -m app.ingestion.cli
    # building-sources` lists what exists), and a missing asset is reported as
    # "footprints_unavailable", never replaced by invented footprints.
    BUILDING_FOOTPRINTS_ASSET: str = "projects/sat-io/open-datasets/MSBuildings/Pakistan"
    BUILDING_FOOTPRINTS_SOURCE: str = "Microsoft Global ML Building Footprints"
    # Classification cuts on backscatter change (%), from the project scope.
    BUILDING_DAMAGE_DESTROYED_PCT: float = 50.0
    BUILDING_DAMAGE_PARTIAL_PCT: float = 25.0
    # Footprints measured per district run; beyond it the run is "partial".
    BUILDING_DAMAGE_MAX_BUILDINGS: int = 5000

    # The sign-in / register CAPTCHA is self-hosted (app/core/captcha.py) and
    # needs no configuration: answers are HMAC'd with SECRET_KEY above.

    # ---------------------------------------------------------------
    # Section 9.7 — alert notification delivery
    # ---------------------------------------------------------------
    #
    # Every value here is optional, and unset is a supported state: the alert
    # engine still raises, stores and displays alerts, and the delivery stage
    # records each unconfigured channel as skipped with the reason. A missing
    # key must never look like a successful send.
    #
    # Email: SendGrid's v3 Mail Send API over httpx, which is already a
    # dependency. The official SDK would add one for a single POST.
    SENDGRID_API_KEY: Optional[str] = None
    # SendGrid rejects a send whose From address is not a verified sender, so
    # this has no safe default to guess.
    SENDGRID_FROM_EMAIL: Optional[str] = None
    SENDGRID_FROM_NAME: str = "GeoVision AI"

    # Push: Firebase Cloud Messaging HTTP v1. Needs the Firebase project id and
    # a service-account key with the cloudmessaging scope; the access token is
    # minted with google-auth, already a dependency for Earth Engine.
    #
    # The legacy FCM server key is deliberately not supported: Google shut that
    # endpoint down in 2024, so accepting one would be accepting a credential
    # that cannot work.
    FCM_PROJECT_ID: Optional[str] = None
    # Raw service-account JSON, a path to the .json file, or base64 of either
    # (CI secret stores mangle embedded newlines). Same three shapes the GEE
    # loader accepts, for one convention across the project.
    FCM_CREDENTIALS: Optional[str] = None

    # A failed delivery is retried in place on later cycles up to this many
    # attempts, then left alone. Without a ceiling, one permanently bad address
    # is retried every night forever.
    NOTIFICATION_MAX_ATTEMPTS: int = 3
    # Alerts older than this are never notified, so a backfill or a long
    # outage cannot flood recipients with history the moment delivery is
    # configured.
    NOTIFICATION_MAX_AGE_DAYS: int = 3

    @field_validator("SENDGRID_FROM_EMAIL")
    @classmethod
    def _sender_looks_like_an_address(cls, v: Optional[str]) -> Optional[str]:
        if v is None or not v.strip():
            return None
        v = v.strip()
        if "@" not in v or v.startswith("@") or v.endswith("@"):
            raise ValueError(
                "SENDGRID_FROM_EMAIL must be a verified sender address, "
                f"not {v!r}"
            )
        return v

    @field_validator("NOTIFICATION_MAX_ATTEMPTS", "NOTIFICATION_MAX_AGE_DAYS")
    @classmethod
    def _positive_notification_bounds(cls, v: int) -> int:
        if v < 1:
            raise ValueError("notification bounds must be at least 1")
        return v

    @property
    def email_configured(self) -> bool:
        return bool(self.SENDGRID_API_KEY and self.SENDGRID_FROM_EMAIL)

    @property
    def push_configured(self) -> bool:
        return bool(self.FCM_PROJECT_ID and self.FCM_CREDENTIALS)

    # Field report photographs go to the PRIVATE Supabase Storage bucket created
    # by migration 0022. Server-side only: the service-role key must never reach
    # the browser or the repository. Unset, photo upload answers 503 and says
    # so; reports themselves still work.
    SUPABASE_URL: Optional[str] = None  # https://<project-ref>.supabase.co
    SUPABASE_SERVICE_ROLE_KEY: Optional[str] = None
    FIELD_PHOTO_BUCKET: str = "field-report-photos"

    @property
    def photo_storage_configured(self) -> bool:
        return bool(self.SUPABASE_URL and self.SUPABASE_SERVICE_ROLE_KEY)

    # Module 9.2 — drought index. See docs/module-9.2-drought-index.md.
    #
    # LST anomaly (°C, departure from the district's monthly climatology) that
    # maps to a scaled score of 100 (min) and 0 (max). ±5 °C spans roughly the
    # central 90% of stored anomalies (p5 −5.3, p95 +5.0), measured against
    # the live gv_metric_baselines; see docs/module-9.2-existing-schema.md.
    DROUGHT_LST_ANOMALY_MIN_C: float = -5.0
    DROUGHT_LST_ANOMALY_MAX_C: float = 5.0
    # SPI accumulation window and the minimum number of prior years with a
    # complete window before a gamma fit is attempted. WMO guidance is 30+
    # years; the ingestion record starts at GEE_HISTORICAL_START (2016), which
    # caps the reference at ~10, so 10 is the honest floor for this archive.
    DROUGHT_SPI_WINDOW_DAYS: int = 30
    DROUGHT_SPI_MIN_YEARS: int = 10

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    @field_validator("ALGORITHM")
    @classmethod
    def _supported_algorithm(cls, v: str) -> str:
        # "none" would make every token trivially forgeable.
        if v not in {"HS256", "HS384", "HS512"}:
            raise ValueError(f"unsupported JWT algorithm: {v}")
        return v

    @field_validator(
        "ACCESS_TOKEN_EXPIRE_MINUTES",
        "REFRESH_TOKEN_IDLE_MINUTES",
        "REFRESH_TOKEN_EXPIRE_DAYS",
    )
    @classmethod
    def _positive_expiry(cls, v: int, info: ValidationInfo) -> int:
        if v <= 0:
            raise ValueError(f"{info.field_name} must be positive")
        return v

    @model_validator(mode="after")
    def _drought_bounds_are_valid(self) -> "Settings":
        if self.DROUGHT_LST_ANOMALY_MIN_C >= self.DROUGHT_LST_ANOMALY_MAX_C:
            raise ValueError(
                "DROUGHT_LST_ANOMALY_MIN_C must be below DROUGHT_LST_ANOMALY_MAX_C"
            )
        if self.DROUGHT_SPI_WINDOW_DAYS <= 0 or self.DROUGHT_SPI_MIN_YEARS < 2:
            raise ValueError(
                "DROUGHT_SPI_WINDOW_DAYS must be positive and DROUGHT_SPI_MIN_YEARS >= 2"
            )
        return self

    @model_validator(mode="after")
    def _docs_off_in_production(self) -> "Settings":
        """Interactive docs can never be on in production, whatever the env says.

        A default alone was not enough: the variable is set per deployment, and
        one stray ENABLE_DOCS=true in a dashboard would publish the whole API
        surface. This makes it unreachable rather than merely off by default.
        """
        if self.ENVIRONMENT.lower() in {"production", "prod"} and self.ENABLE_DOCS:
            object.__setattr__(self, "ENABLE_DOCS", False)
        return self

    @model_validator(mode="after")
    def _secret_key_is_safe(self) -> "Settings":
        is_production = self.ENVIRONMENT.lower() in {"production", "prod"}
        if self.SECRET_KEY == INSECURE_DEFAULT_SECRET or len(self.SECRET_KEY) < 32:
            if is_production:
                raise ValueError(
                    "SECRET_KEY must be set to a strong random value (32+ chars) "
                    "in production. Generate one with: "
                    "python -c \"import secrets; print(secrets.token_urlsafe(48))\""
                )
            warnings.warn(
                "SECRET_KEY is the insecure default or too short. Fine for local "
                "development; must be replaced before deploying.",
                stacklevel=2,
            )
        return self

    @property
    def cors_origins(self) -> list[str]:
        origins = [o.strip().rstrip("/") for o in self.CORS_ORIGINS.split(",")]
        return [o for o in origins if o]

    @property
    def cors_origin_regex(self) -> Optional[str]:
        """CORS_ORIGIN_REGEX, plus any local port outside production.

        `next dev` moves to 3001, 3002, ... when 3000 is taken, and the exact
        CORS_ORIGINS list then rejects the preflight with a bare 400, which the
        browser reports as "Cannot reach the API". Production is unaffected.
        """
        local = r"^http://(localhost|127\.0\.0\.1)(:\d+)?$"
        if self.is_production:
            return self.CORS_ORIGIN_REGEX
        if not self.CORS_ORIGIN_REGEX:
            return local
        return f"(?:{self.CORS_ORIGIN_REGEX})|(?:{local})"

    @property
    def is_production(self) -> bool:
        return self.ENVIRONMENT.lower() in {"production", "prod"}


settings = Settings()
