"""Self-hosted alphanumeric CAPTCHA challenges

Additive. One new table holding outstanding challenges for the sign-in and
register forms. A row stores an HMAC of the answer (never the answer), lives
for a few minutes, and is deleted on its first verification attempt, so each
code permits exactly one guess.

Same Row Level Security treatment as the other authentication tables (0012):
enabled with no policies and no grants for Supabase's `anon` / `authenticated`
API roles, so the table is reachable only by the backend.

Revision ID: 0013_auth_captcha_challenges
Revises: 0012_auth_login_events
Create Date: 2026-10-04
"""
import sqlalchemy as sa
from alembic import op

revision = "0013_auth_captcha_challenges"
down_revision = "0012_auth_login_events"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "auth_captcha_challenges",
        sa.Column("id", sa.String(length=64), primary_key=True),
        sa.Column("answer_hash", sa.String(length=64), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index(
        "ix_captcha_challenges_expires", "auth_captcha_challenges", ["expires_at"]
    )
    op.execute("ALTER TABLE public.auth_captcha_challenges ENABLE ROW LEVEL SECURITY")
    op.execute(
        """
        DO $$
        BEGIN
          IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
            EXECUTE 'REVOKE ALL ON public.auth_captcha_challenges FROM anon';
          END IF;
          IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
            EXECUTE 'REVOKE ALL ON public.auth_captcha_challenges FROM authenticated';
          END IF;
        END
        $$;
        """
    )


def downgrade() -> None:
    op.drop_index("ix_captcha_challenges_expires", table_name="auth_captcha_challenges")
    op.drop_table("auth_captcha_challenges")
