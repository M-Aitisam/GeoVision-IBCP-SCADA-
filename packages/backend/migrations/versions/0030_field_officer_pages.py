"""Let role_page_permissions hold rows for the field_officer role.

The Page access screen now has a Field officer column. Until this has run,
saving a change in that column is refused by the CHECK constraint; the other
columns are unaffected.

Revision ID: 0030_field_officer_pages
Revises: 0029_field_photo_analysis
"""
from alembic import op

revision = "0030_field_officer_pages"
down_revision = "0029_field_photo_analysis"
branch_labels = None
depends_on = None

NAME = "ck_role_page_permission_role"


def _set(roles: str) -> None:
    op.execute(f"ALTER TABLE role_page_permissions DROP CONSTRAINT IF EXISTS {NAME}")
    op.execute(f"ALTER TABLE role_page_permissions ADD CONSTRAINT {NAME} CHECK (role IN ({roles}))")


def upgrade() -> None:
    _set("'viewer', 'user', 'field_officer', 'operator', 'admin'")


def downgrade() -> None:
    op.execute("DELETE FROM role_page_permissions WHERE role = 'field_officer'")
    _set("'viewer', 'user', 'operator', 'admin'")
