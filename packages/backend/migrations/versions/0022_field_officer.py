"""Field officer role, district assignments, report photos, alert read state

Additive only. Nothing existing is dropped or rewritten:

* users.ck_user_role is widened to also accept 'field_officer' (the constraint
  is re-created with a superset of the old values, so every existing row
  still satisfies it);
* gv_field_reports gains six nullable columns (kind, category, title,
  observed_at, location_description, reporter_user_id) and one index;
  existing reports keep their values;
* three new tables: gv_officer_districts, gv_field_report_photos,
  gv_alert_reads;
* RLS on the new tables, deny-by-default like 0021 (the backend connects as
  the table owner; anon/authenticated get no privileges);
* a PRIVATE Supabase Storage bucket "field-report-photos" (5 MB, JPEG/PNG/
  WebP), only where the storage schema exists. Photos are served through the
  API after an access check, never by public URL.

Revision ID: 0022_field_officer
Revises: 0021_rls_lockdown
Create Date: 2026-12-03
"""
import sqlalchemy as sa
from alembic import op

revision = "0022_field_officer"
down_revision = "0021_rls_lockdown"
branch_labels = None
depends_on = None

ROLES_BEFORE = ("super_admin", "admin", "operator", "user", "viewer")
ROLES_AFTER = ROLES_BEFORE + ("field_officer",)
NEW_TABLES = ("gv_officer_districts", "gv_field_report_photos", "gv_alert_reads")
BUCKET = "field-report-photos"
BUCKET_LIMIT_BYTES = 5 * 1024 * 1024
BUCKET_TYPES = ("image/jpeg", "image/png", "image/webp")


def _role_check(roles: tuple[str, ...]) -> str:
    return "role IN (" + ",".join(f"'{r}'" for r in roles) + ")"


def upgrade() -> None:
    op.drop_constraint("ck_user_role", "users", type_="check")
    op.create_check_constraint("ck_user_role", "users", _role_check(ROLES_AFTER))

    for name, column in (
        ("report_kind", sa.String(16)),
        ("category", sa.String(40)),
        ("title", sa.String(200)),
        ("observed_at", sa.DateTime(timezone=True)),
        ("location_description", sa.String(500)),
        ("reporter_user_id", sa.String(36)),
    ):
        op.add_column("gv_field_reports", sa.Column(name, column, nullable=True))
    op.create_index(
        "ix_field_report_reporter", "gv_field_reports", ["reporter_user_id", "reported_at"]
    )

    op.create_table(
        "gv_officer_districts",
        sa.Column("user_id", sa.String(36), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column(
            "region_id", sa.String(64),
            sa.ForeignKey("gv_region_geometry_stats.region_id"), nullable=False,
        ),
        sa.Column("assigned_by", sa.String(50), nullable=True),
        sa.Column("assigned_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.PrimaryKeyConstraint("user_id", "region_id"),
    )
    op.create_index("ix_officer_district_region", "gv_officer_districts", ["region_id"])

    op.create_table(
        "gv_field_report_photos",
        sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
        sa.Column(
            "report_id", sa.String(48),
            sa.ForeignKey("gv_field_reports.report_id", ondelete="CASCADE"), nullable=False,
        ),
        sa.Column("storage_path", sa.String(512), nullable=False, unique=True),
        sa.Column("content_type", sa.String(32), nullable=False),
        sa.Column("size_bytes", sa.Integer(), nullable=False),
        sa.Column("uploaded_by", sa.String(50), nullable=False),
        sa.Column("uploaded_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_index("ix_field_report_photo_report", "gv_field_report_photos", ["report_id"])

    op.create_table(
        "gv_alert_reads",
        sa.Column("user_id", sa.String(36), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column(
            "alert_id", sa.String(64),
            sa.ForeignKey("gv_alerts.alert_id", ondelete="CASCADE"), nullable=False,
        ),
        sa.Column("read_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.PrimaryKeyConstraint("user_id", "alert_id"),
    )

    for table in NEW_TABLES:
        op.execute(f"ALTER TABLE public.{table} ENABLE ROW LEVEL SECURITY")
    op.execute(f"""
    DO $$
    BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')
         AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        REVOKE ALL ON {", ".join("public." + t for t in NEW_TABLES)} FROM anon, authenticated;
      END IF;
    END $$;
    """)

    types = ",".join(f"'{t}'" for t in BUCKET_TYPES)
    op.execute(f"""
    DO $$
    BEGIN
      IF to_regclass('storage.buckets') IS NOT NULL THEN
        INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
        VALUES ('{BUCKET}', '{BUCKET}', false, {BUCKET_LIMIT_BYTES}, ARRAY[{types}])
        ON CONFLICT (id) DO NOTHING;
      END IF;
    END $$;
    """)


def downgrade() -> None:
    # The bucket is left in place: removing it would delete uploaded photos.
    op.drop_table("gv_alert_reads")
    op.drop_index("ix_field_report_photo_report", table_name="gv_field_report_photos")
    op.drop_table("gv_field_report_photos")
    op.drop_index("ix_officer_district_region", table_name="gv_officer_districts")
    op.drop_table("gv_officer_districts")
    op.drop_index("ix_field_report_reporter", table_name="gv_field_reports")
    for name in ("reporter_user_id", "location_description", "observed_at", "title", "category", "report_kind"):
        op.drop_column("gv_field_reports", name)
    # Restoring the narrower check fails while any field_officer row exists,
    # which is the right outcome: those accounts would otherwise be orphaned.
    op.drop_constraint("ck_user_role", "users", type_="check")
    op.create_check_constraint("ck_user_role", "users", _role_check(ROLES_BEFORE))
