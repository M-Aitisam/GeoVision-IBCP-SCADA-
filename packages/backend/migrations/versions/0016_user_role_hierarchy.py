"""Role hierarchy: super_admin tier and a CHECK constraint on users.role

Two changes, both about the same hole.

`users.role` was a free String(20) validated only by Pydantic, so any direct
SQL write or Supabase console edit could store a role that no require_roles()
set matches — which does not grant access, it silently removes it, locking
that account out of every gated route with no error anyone would connect to
the cause. The CHECK constraint moves that rule into the database.

The constraint also admits 'super_admin', the new top tier. It is seeded with
scripts/create_admin.py --role super_admin, never granted over the API, and
exists because a flat 'admin' role is not a hierarchy: every admin could mint,
demote and disable every other admin, and demoting the last one locked the
whole team out of the admin API permanently.

Pre-existing rows are normalised before the constraint is added, because an
ALTER TABLE ... ADD CONSTRAINT fails outright on a single offending row and
would otherwise abort the deploy. Anything unrecognised becomes 'viewer' —
the least privilege available, so a normalisation mistake cannot grant
anything.

Revision ID: 0016_user_role_hierarchy
Revises: 0015_building_damage
Create Date: 2026-10-16
"""
import sqlalchemy as sa
from alembic import op

revision = "0016_user_role_hierarchy"
down_revision = "0015_building_damage"
branch_labels = None
depends_on = None

VALID = ("super_admin", "admin", "operator", "user", "viewer")
CONSTRAINT = "ck_user_role"


def upgrade() -> None:
    # Fail closed: an unknown role becomes the least-privileged one rather
    # than blocking the migration.
    op.execute(
        sa.text(
            "UPDATE users SET role = 'viewer' "
            "WHERE role IS NULL OR role NOT IN :valid"
        ).bindparams(sa.bindparam("valid", value=VALID, expanding=True))
    )
    op.create_check_constraint(
        CONSTRAINT,
        "users",
        "role IN ('super_admin','admin','operator','user','viewer')",
    )


def downgrade() -> None:
    op.drop_constraint(CONSTRAINT, "users", type_="check")
    # super_admin has no meaning without the constraint's vocabulary; fold it
    # back to admin so the column stays consistent with the older code.
    op.execute("UPDATE users SET role = 'admin' WHERE role = 'super_admin'")
