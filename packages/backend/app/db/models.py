# packages/backend/app/db/models.py
import uuid
from datetime import date, datetime, timezone
from typing import Optional

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    String,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.database import Base


def _new_uuid() -> str:
    return str(uuid.uuid4())


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


class User(Base):
    __tablename__ = "users"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_new_uuid)
    username: Mapped[str] = mapped_column(String(50), unique=True, index=True, nullable=False)
    email: Mapped[str] = mapped_column(String(255), unique=True, index=True, nullable=False)
    full_name: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    # Null for accounts created purely via Google OAuth (no password set).
    hashed_password: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    role: Mapped[str] = mapped_column(String(20), default="user", nullable=False)
    team: Mapped[Optional[str]] = mapped_column(String(50), nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    google_id: Mapped[Optional[str]] = mapped_column(String(255), unique=True, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, nullable=False)
    # Null until the account signs in for the first time. Written by the two
    # paths that mint a token (/auth/token and /auth/google/exchange), so it
    # means "last successful sign-in", not "last request".
    last_login_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    # Soft delete. Null means a live account; a timestamp means the account was
    # deleted by an administrator and is hidden from the normal list.
    #
    # Distinct from is_active, which is the *temporary* state: a disabled
    # account is visible in the list and can be re-enabled, a deleted one has
    # to be explicitly restored. Deleting also sets is_active False, so every
    # existing access check already refuses it without being taught about this
    # column.
    #
    # Rows are never removed: the audit log references users by id, and a hard
    # delete would turn its history into dangling identifiers.
    deleted_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True), nullable=True, index=True
    )
    # Set when an administrator resets the password. While true the API admits
    # only /auth/me, /auth/change-password and /auth/logout, so a handed-over
    # temporary password cannot be left in place.
    must_change_password: Mapped[bool] = mapped_column(
        Boolean, default=False, nullable=False
    )

    __table_args__ = (
        # Validation was Pydantic-only, so any direct SQL write or Supabase
        # console edit could set a role no require_roles() set matches —
        # silently locking that account out of everything. The same pattern
        # DroughtScore.severity already uses.
        CheckConstraint(
            "role IN ('super_admin','admin','operator','user','viewer','field_officer')",
            name="ck_user_role",
        ),
    )


class OAuthState(Base):
    """Short-lived CSRF state for the Google OAuth handshake."""

    __tablename__ = "oauth_states"

    state: Mapped[str] = mapped_column(String(64), primary_key=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class ExchangeCode(Base):
    """One-time code handed to the frontend instead of putting a JWT in a redirect URL."""

    __tablename__ = "exchange_codes"

    code: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(36), ForeignKey("users.id"), nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class RefreshToken(Base):
    """One signed-in session's refresh credential.

    Only the SHA-256 of the token is stored. Each token is single-use: /refresh
    deletes the row and issues a successor carrying the same expires_at, so the
    absolute cap counts from the original sign-in, not from the last refresh.
    Logout deletes the row, which is the revocation.
    """

    __tablename__ = "auth_refresh_tokens"

    token_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, nullable=False)
    # Drives the idle timeout: a session nobody has used for
    # REFRESH_TOKEN_IDLE_MINUTES cannot be refreshed.
    last_used_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class CaptchaChallenge(Base):
    """One outstanding alphanumeric CAPTCHA. Deleted on its first verification
    attempt, right or wrong, so every code allows exactly one guess.

    Holds an HMAC of the answer, never the answer itself.
    """

    __tablename__ = "auth_captcha_challenges"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    answer_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class LoginEvent(Base):
    """One sign-in attempt that reached a credential check.

    Never holds a password or a token. `username`/`email` are copied from the
    matched account, never from the request, so a password typed into the
    username box cannot end up stored here.
    """

    __tablename__ = "auth_login_events"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    occurred_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow, nullable=False
    )
    user_id: Mapped[Optional[str]] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    username: Mapped[Optional[str]] = mapped_column(String(50), nullable=True)
    email: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    role: Mapped[Optional[str]] = mapped_column(String(20), nullable=True)
    # password | google | register (the automatic sign-in after signup)
    method: Mapped[str] = mapped_column(String(16), nullable=False)
    # success | invalid_credentials | account_disabled
    status: Mapped[str] = mapped_column(String(24), nullable=False)
    ip_address: Mapped[Optional[str]] = mapped_column(String(45), nullable=True)
    user_agent: Mapped[Optional[str]] = mapped_column(String(512), nullable=True)
    # From the hosting edge's geo headers only; no third-party IP lookup.
    country: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    region: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    city: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)


class RolePagePermission(Base):
    """One deliberate override of a role's default access to one page.

    Only *overrides* are stored. A missing row means the built-in default
    applies, which is the access the role had before this table existed (see
    PAGE_KEYS in app/api/v1/endpoints/admin_settings.py). Storing the whole
    matrix instead would freeze today's defaults into data: a page added later
    would arrive with no row for anybody and be invisible to every role until
    an administrator noticed. With only overrides stored, "reset to defaults"
    is also just the absence of rows rather than a second notion of default
    kept in sync with the first.

    `role` is the granted role, not a user id: this is a policy about tiers,
    and per-account exceptions are a different feature with different audit
    requirements. super_admin is deliberately not storable here — it must
    reach everything, including the page that edits this table, or a single
    save could lock the recovery account out of its own recovery.
    """

    __tablename__ = "role_page_permissions"

    # Composite primary key: one row per role per page is the whole point, and
    # a surrogate id would permit two contradictory rows for the same cell.
    role: Mapped[str] = mapped_column(String(20), primary_key=True)
    page_key: Mapped[str] = mapped_column(String(64), primary_key=True)
    allowed: Mapped[bool] = mapped_column(Boolean, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow, nullable=False
    )
    # Username rather than an FK: the record of who changed a policy must
    # survive the account being deleted, exactly as the audit log does.
    updated_by: Mapped[Optional[str]] = mapped_column(String(50), nullable=True)

    __table_args__ = (
        CheckConstraint(
            "role IN ('admin','operator','user','field_officer','viewer')",
            name="ck_role_page_permission_role",
        ),
    )


class DroughtScore(Base):
    """Module 9.2 — weekly composite Drought Score for one district.

    `region_id` is the GAUL level-2 (district) code the whole observation
    store is keyed by. The project has no tehsil table; see
    docs/module-9.2-existing-schema.md for why this is not called tehsil_id.

    `drought_score` is the RAW weekly score. `severity` is the tier AFTER
    two-week hysteresis, so the two can disagree for one week; the raw tier
    of any past week is recoverable as classify_severity(drought_score),
    which is what the hysteresis reads instead of a candidate column.

    The raw inputs and their dates are stored beside the scaled components so
    any score can be traced back to the observations behind it.
    """

    __tablename__ = "drought_scores"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    region_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("gv_region_geometry_stats.region_id"), nullable=False
    )
    # Week-ending Sunday; the weekly grid the hysteresis counts in.
    score_date: Mapped[date] = mapped_column(Date, nullable=False)

    drought_score: Mapped[int] = mapped_column(Integer, nullable=False)
    severity: Mapped[str] = mapped_column(String(20), nullable=False)
    previous_severity: Mapped[Optional[str]] = mapped_column(String(20), nullable=True)

    ndvi_scaled: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    spi_scaled: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    lst_scaled: Mapped[Optional[float]] = mapped_column(Float, nullable=True)

    # Provenance: raw inputs and where they came from.
    ndvi_value: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    ndvi_observation_date: Mapped[Optional[date]] = mapped_column(Date, nullable=True)
    spi_value: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    spi_reference_years: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    lst_anomaly_c: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    lst_observation_date: Mapped[Optional[date]] = mapped_column(Date, nullable=True)
    calculation_version: Mapped[str] = mapped_column(String(16), nullable=False)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow, nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow, onupdate=_utcnow, nullable=False
    )

    __table_args__ = (
        # The upsert key, and the only index needed: per-district history and
        # "latest per district" (DISTINCT ON region_id ORDER BY score_date
        # DESC) are both served by scanning this btree.
        UniqueConstraint("region_id", "score_date", name="uq_drought_region_score_date"),
        CheckConstraint("drought_score BETWEEN 0 AND 100", name="ck_drought_score_range"),
        CheckConstraint(
            "severity IN ('Normal','Watch','Moderate','Severe','Extreme')",
            name="ck_drought_severity_label",
        ),
    )
