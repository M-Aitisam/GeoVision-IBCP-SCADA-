"""Role → page visibility overrides

One new table. Nothing existing changes, and the table starts empty, which is
exactly "every role keeps the access it has today": the API treats a missing
row as the built-in default for that page (PAGE_KEYS in
app/api/v1/endpoints/admin_settings.py), and those defaults are the role gates
the sidebar and the route guards already applied.

Only overrides are stored, never the whole matrix. Writing every cell would
freeze today's defaults into data, so a page added in a later release would
have no row for any role and be invisible to everybody until someone noticed;
and "reset to defaults" would become a second copy of the defaults to keep in
step with the first instead of simply deleting the rows.

super_admin is excluded by a CHECK rather than by convention. That tier has to
reach everything, including /admin/settings itself — if a save could write a
super_admin row, one mistaken click could lock the seeded recovery account out
of the page it would need to undo the mistake.

Revision ID: 0018_role_page_permissions
Revises: 0017_user_soft_delete
Create Date: 2026-10-21
"""
import sqlalchemy as sa
from alembic import op

revision = "0018_role_page_permissions"
down_revision = "0017_user_soft_delete"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "role_page_permissions",
        sa.Column("role", sa.String(length=20), nullable=False),
        sa.Column("page_key", sa.String(length=64), nullable=False),
        sa.Column("allowed", sa.Boolean(), nullable=False),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.Column("updated_by", sa.String(length=50), nullable=True),
        # Composite PK: one row per role per page. A surrogate id would allow
        # two contradictory rows for the same cell.
        sa.PrimaryKeyConstraint("role", "page_key"),
        sa.CheckConstraint(
            "role IN ('admin','operator','user','viewer')",
            name="ck_role_page_permission_role",
        ),
    )
    # Every read is "the overrides for one role", which the leading PK column
    # already serves, so no further index is warranted at this size (at most
    # four roles times the page count).


def downgrade() -> None:
    # Dropping the table restores the built-in defaults, since those are what
    # the absence of rows means. Any configured restriction is discarded.
    op.drop_table("role_page_permissions")
