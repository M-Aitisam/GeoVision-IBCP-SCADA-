"""F7 — record the last successful sign-in per account

Additive: one nullable column on `users`. Nothing existing is altered, so every
authentication path keeps working whether or not this has been applied; the
column is simply NULL for accounts that have not signed in since.

It exists because /admin/users had no way to answer "is this account still in
use?", which is the question an administrator asks before disabling one.

Revision ID: 0010_user_last_login
Revises: 0009_alert_notifications
Create Date: 2026-09-23
"""
import sqlalchemy as sa
from alembic import op

revision = "0010_user_last_login"
down_revision = "0009_alert_notifications"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "users",
        sa.Column("last_login_at", sa.DateTime(timezone=True), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("users", "last_login_at")
