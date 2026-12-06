"""Field report triage and escalation workflow

* gv_field_reports.verification_status moves to the workflow vocabulary
  (app/services/report_workflow.py). Existing rows are rewritten in place:
      PENDING             -> pending_operator
      NEEDS_INVESTIGATION -> in_review
      CONFIRMED           -> confirmed
      REJECTED            -> rejected
  No row is deleted, and downgrade() maps every state back.
* a CHECK constraint so only workflow states can be stored;
* the column default becomes 'pending_operator';
* five nullable columns for the operator's triage (triaged_by, triaged_at,
  triage_notes, escalated_at, last_action);
* gv_field_report_reads: per-user read state for report notifications, RLS
  deny-by-default like 0021/0022.

Revision ID: 0025_report_triage_workflow
Revises: 0024_all_observations_view
Create Date: 2026-12-06
"""
import sqlalchemy as sa
from alembic import op

revision = "0025_report_triage_workflow"
down_revision = "0024_all_observations_view"
branch_labels = None
depends_on = None

TABLE = "gv_field_reports"
STATES = ("pending_operator", "in_review", "escalated_to_admin", "confirmed", "rejected", "resolved")
LEGACY = {
    "PENDING": "pending_operator",
    "NEEDS_INVESTIGATION": "in_review",
    "CONFIRMED": "confirmed",
    "REJECTED": "rejected",
}
CHECK = "ck_field_report_status"
READS = "gv_field_report_reads"


def upgrade() -> None:
    for old, new in LEGACY.items():
        op.execute(
            sa.text(f"UPDATE {TABLE} SET verification_status = :new WHERE verification_status = :old")
            .bindparams(new=new, old=old)
        )
    # Anything else (free text written before validation existed) goes back to
    # the operators rather than failing the constraint.
    allowed = ",".join(f"'{s}'" for s in STATES)
    op.execute(f"UPDATE {TABLE} SET verification_status = 'pending_operator' "
               f"WHERE verification_status NOT IN ({allowed})")
    op.alter_column(TABLE, "verification_status", server_default="pending_operator")
    op.create_check_constraint(CHECK, TABLE, f"verification_status IN ({allowed})")

    for name, column in (
        ("triaged_by", sa.String(128)),
        ("triaged_at", sa.DateTime(timezone=True)),
        ("triage_notes", sa.Text()),
        ("escalated_at", sa.DateTime(timezone=True)),
        ("last_action", sa.String(24)),
    ):
        op.add_column(TABLE, sa.Column(name, column, nullable=True))

    op.create_table(
        READS,
        sa.Column("user_id", sa.String(36), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column(
            "report_id", sa.String(48),
            sa.ForeignKey(f"{TABLE}.report_id", ondelete="CASCADE"), nullable=False,
        ),
        sa.Column("read_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.PrimaryKeyConstraint("user_id", "report_id"),
    )
    op.execute(f"ALTER TABLE public.{READS} ENABLE ROW LEVEL SECURITY")
    op.execute(f"""
    DO $$
    BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')
         AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        REVOKE ALL ON public.{READS} FROM anon, authenticated;
      END IF;
    END $$;
    """)


def downgrade() -> None:
    op.drop_table(READS)
    for name in ("last_action", "escalated_at", "triage_notes", "triaged_at", "triaged_by"):
        op.drop_column(TABLE, name)
    op.drop_constraint(CHECK, TABLE, type_="check")
    back = {
        "pending_operator": "PENDING",
        "in_review": "NEEDS_INVESTIGATION",
        # Both had no pre-workflow equivalent; they were awaiting a decision.
        "escalated_to_admin": "NEEDS_INVESTIGATION",
        "resolved": "REJECTED",
        "confirmed": "CONFIRMED",
        "rejected": "REJECTED",
    }
    for new, old in back.items():
        op.execute(
            sa.text(f"UPDATE {TABLE} SET verification_status = :old WHERE verification_status = :new")
            .bindparams(new=new, old=old)
        )
    op.alter_column(TABLE, "verification_status", server_default="PENDING")
