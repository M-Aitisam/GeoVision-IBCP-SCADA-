"""Refresh tokens

One new table. Before this, a session was a single 30-minute access token with
no way to extend it, so an active user was signed out mid-task every half hour.
A refresh token lets the dashboard trade for a new access token while the
person is still working, and expires on its own once they stop: unused for
REFRESH_TOKEN_IDLE_MINUTES, or REFRESH_TOKEN_EXPIRE_DAYS after sign-in.

Only a SHA-256 of each token is stored, and rows are deleted rather than
flagged when they are rotated or revoked, so the table holds live sessions and
nothing a leak could replay.

Revision ID: 0019_auth_refresh_tokens
Revises: 0018_role_page_permissions
Create Date: 2026-10-22
"""
import sqlalchemy as sa
from alembic import op

revision = "0019_auth_refresh_tokens"
down_revision = "0018_role_page_permissions"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "auth_refresh_tokens",
        sa.Column("token_hash", sa.String(length=64), primary_key=True),
        sa.Column(
            "user_id",
            sa.String(length=36),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.Column(
            "last_used_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
    )
    # Sign-in purges the account's stale rows by user_id.
    op.create_index(
        "ix_auth_refresh_tokens_user_id", "auth_refresh_tokens", ["user_id"]
    )


def downgrade() -> None:
    # Every outstanding session ends; users sign in again on their next 401.
    op.drop_index("ix_auth_refresh_tokens_user_id", table_name="auth_refresh_tokens")
    op.drop_table("auth_refresh_tokens")
