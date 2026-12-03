"""Soft delete and administrator-forced password change

Two additive columns on `users`.

`deleted_at` is the soft delete. Rows are never removed: auth_login_events and
the audit log both reference users by id, so a hard DELETE would turn recorded
history into dangling identifiers, and the FK on auth_login_events.user_id
would either block the delete or null the attribution. Deleting also sets
is_active = false, which means every existing access check refuses the account
without being taught about this column — the new column only decides what the
admin list shows and whether Restore is offered.

`must_change_password` backs the reset flow. An administrator resetting a
password gets a one-time value shown once in the response (never emailed), and
the account is held to /auth/me, /auth/change-password and /auth/logout until
it is changed, so the temporary value cannot be left in place indefinitely.

Both columns are nullable or defaulted, so existing rows need no backfill:
NULL deleted_at is exactly "not deleted", and the server default false is
exactly "no forced change pending".

Revision ID: 0017_user_soft_delete
Revises: 0016_user_role_hierarchy
Create Date: 2026-10-16
"""
import sqlalchemy as sa
from alembic import op

revision = "0017_user_soft_delete"
down_revision = "0016_user_role_hierarchy"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "users", sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True)
    )
    op.add_column(
        "users",
        sa.Column(
            "must_change_password",
            sa.Boolean(),
            nullable=False,
            # server_default, not default: the column is NOT NULL and existing
            # rows are filled by the ALTER itself. A Python-side default would
            # leave them null and the statement would fail.
            server_default=sa.false(),
        ),
    )
    # The admin list filters on this on every load, and "not deleted" is the
    # overwhelmingly common case, so a partial index would mostly be read for
    # the rows it excludes. A plain index is the simpler fit at this size.
    op.create_index("ix_users_deleted_at", "users", ["deleted_at"])


def downgrade() -> None:
    op.drop_index("ix_users_deleted_at", table_name="users")
    op.drop_column("users", "must_change_password")
    # Accounts soft-deleted while this revision was applied stay disabled
    # rather than silently returning to the list as live accounts.
    op.drop_column("users", "deleted_at")
