"""Sign-in activity log, and Row Level Security on the authentication tables

Additive. One new table; nothing existing is altered, so every authentication
path keeps working whether or not this has been applied.

`auth_login_events` records each sign-in attempt that reached a credential
check: who (when the account is known), how (password, Google, or the automatic
sign-in that follows registration), whether it succeeded, and the request
metadata a security review needs. It never holds a password or a token. A
failed attempt against a username that does not exist stores NO identifier,
because people routinely type their password into the username box.

Row Level Security
------------------
Supabase exposes the `public` schema through PostgREST to the `anon` and
`authenticated` roles. None of these tables is meant to be reachable that way —
the FastAPI backend connects as the table owner and is the only reader. RLS is
enabled with no policies (deny-all for those API roles) and their remaining
grants are revoked. The table owner is unaffected, because RLS is not applied
to the owner unless FORCE is set, which it deliberately is not.

The grant/revoke block is skipped where the Supabase roles do not exist, so a
plain local Postgres still migrates.

Revision ID: 0012_auth_login_events
Revises: 0011_flood_extent_and_built_up
Create Date: 2026-10-04
"""
import sqlalchemy as sa
from alembic import op

revision = "0012_auth_login_events"
down_revision = "0011_flood_extent_and_built_up"
branch_labels = None
depends_on = None

_AUTH_TABLES = ("users", "oauth_states", "exchange_codes", "auth_login_events")


def upgrade() -> None:
    op.create_table(
        "auth_login_events",
        sa.Column("id", sa.BigInteger(), autoincrement=True, primary_key=True),
        sa.Column(
            "occurred_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        # SET NULL so deleting an account keeps its sign-in history auditable.
        sa.Column(
            "user_id",
            sa.String(length=36),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("username", sa.String(length=50), nullable=True),
        sa.Column("email", sa.String(length=255), nullable=True),
        sa.Column("role", sa.String(length=20), nullable=True),
        sa.Column("method", sa.String(length=16), nullable=False),
        sa.Column("status", sa.String(length=24), nullable=False),
        sa.Column("ip_address", sa.String(length=45), nullable=True),
        sa.Column("user_agent", sa.String(length=512), nullable=True),
        sa.Column("country", sa.String(length=64), nullable=True),
        sa.Column("region", sa.String(length=128), nullable=True),
        sa.Column("city", sa.String(length=128), nullable=True),
        sa.CheckConstraint(
            "method IN ('password','google','register')", name="ck_login_event_method"
        ),
    )
    op.create_index("ix_login_events_recent", "auth_login_events", ["occurred_at"])
    op.create_index(
        "ix_login_events_user", "auth_login_events", ["user_id", "occurred_at"]
    )

    for table in _AUTH_TABLES:
        op.execute(f"ALTER TABLE public.{table} ENABLE ROW LEVEL SECURITY")

    tables = ", ".join(f"public.{t}" for t in _AUTH_TABLES)
    op.execute(
        f"""
        DO $$
        BEGIN
          IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
            EXECUTE 'REVOKE ALL ON {tables} FROM anon';
          END IF;
          IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
            EXECUTE 'REVOKE ALL ON {tables} FROM authenticated';
          END IF;
        END
        $$;
        """
    )
    op.execute(
        """
        DO $$
        BEGIN
          IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
            EXECUTE 'REVOKE ALL ON SEQUENCE public.auth_login_events_id_seq FROM anon';
          END IF;
          IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
            EXECUTE 'REVOKE ALL ON SEQUENCE public.auth_login_events_id_seq FROM authenticated';
          END IF;
        END
        $$;
        """
    )


def downgrade() -> None:
    # Grants are not restored: the revoked privileges (TRUNCATE, TRIGGER,
    # REFERENCES) were never used by the application.
    for table in ("users", "oauth_states", "exchange_codes"):
        op.execute(f"ALTER TABLE public.{table} DISABLE ROW LEVEL SECURITY")
    op.drop_index("ix_login_events_user", table_name="auth_login_events")
    op.drop_index("ix_login_events_recent", table_name="auth_login_events")
    op.drop_table("auth_login_events")
