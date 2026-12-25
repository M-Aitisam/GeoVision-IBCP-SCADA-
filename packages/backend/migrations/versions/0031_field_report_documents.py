"""Documents on field reports, and assigning a report to one operator.

Additive only:

* gv_field_report_documents (RLS on, no policy: the API is the only reader);
* gv_field_reports.assigned_to / assigned_at, null = not assigned;
* a PRIVATE Storage bucket "field-report-documents" (10 MB; PDF, Word, images),
  only where the storage schema exists.

Must run before the API version that maps these is deployed: that version
selects the new columns whenever it reads a report.

Revision ID: 0031_field_report_documents
Revises: 0030_field_officer_pages
"""
from alembic import op

revision = "0031_field_report_documents"
down_revision = "0030_field_officer_pages"
branch_labels = None
depends_on = None

BUCKET = "field-report-documents"
LIMIT_BYTES = 10 * 1024 * 1024
TYPES = (
    "application/pdf",
    "application/msword",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "image/jpeg", "image/png", "image/webp",
)


def upgrade() -> None:
    op.execute("""
    CREATE TABLE gv_field_report_documents (
        id           bigserial PRIMARY KEY,
        report_id    varchar(48) NOT NULL REFERENCES gv_field_reports(report_id) ON DELETE CASCADE,
        storage_path varchar(512) NOT NULL UNIQUE,
        content_type varchar(100) NOT NULL,
        size_bytes   integer NOT NULL,
        uploaded_by  varchar(50) NOT NULL,
        uploaded_at  timestamptz NOT NULL DEFAULT now(),
        filename     varchar(200) NOT NULL
    )
    """)
    op.execute("CREATE INDEX ix_field_report_document_report ON gv_field_report_documents (report_id)")
    op.execute("ALTER TABLE gv_field_report_documents ENABLE ROW LEVEL SECURITY")
    op.execute("""
    DO $$
    BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')
         AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        REVOKE ALL ON gv_field_report_documents FROM anon, authenticated;
      END IF;
    END $$;
    """)

    op.execute("ALTER TABLE gv_field_reports ADD COLUMN assigned_to varchar(50), ADD COLUMN assigned_at timestamptz")

    types = ",".join(f"'{t}'" for t in TYPES)
    op.execute(f"""
    DO $$
    BEGIN
      IF to_regclass('storage.buckets') IS NOT NULL THEN
        INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
        VALUES ('{BUCKET}', '{BUCKET}', false, {LIMIT_BYTES}, ARRAY[{types}])
        ON CONFLICT (id) DO NOTHING;
      END IF;
    END $$;
    """)


def downgrade() -> None:
    # The bucket is left in place: removing it would delete uploaded documents.
    op.execute("ALTER TABLE gv_field_reports DROP COLUMN assigned_to, DROP COLUMN assigned_at")
    op.execute("DROP TABLE gv_field_report_documents")
