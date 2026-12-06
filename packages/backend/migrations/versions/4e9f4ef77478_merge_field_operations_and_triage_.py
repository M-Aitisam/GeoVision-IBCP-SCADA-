"""merge field operations and triage workflow

Revision ID: 4e9f4ef77478
Revises: 0025_field_operations, 0025_report_triage_workflow
Create Date: 2026-12-06 16:08:01.727379

"""
from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision = '4e9f4ef77478'
down_revision = ('0025_field_operations', '0025_report_triage_workflow')
branch_labels = None
depends_on = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
