"""Section 9.7 — alert notification subscriptions, device tokens, delivery ledger

Additive. Three new tables; nothing existing is altered, so the alert engine and
the Alert Center keep working unchanged whether or not any delivery channel is
configured.

The chain head when this was written was 0008_drought_scores, so this revision
descends from it. See 0002_add_drought_scores.py for why revision ids, not
filenames, decide chain position.

Revision ID: 0009_alert_notifications
Revises: 0008_drought_scores
Create Date: 2026-09-23
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0009_alert_notifications"
down_revision = "0008_drought_scores"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # ---- who wants to be told, about what -------------------------------
    op.create_table(
        "gv_alert_subscriptions",
        sa.Column("user_id", sa.String(length=36), primary_key=True),
        sa.Column(
            "email_enabled", sa.Boolean(), nullable=False, server_default=sa.false()
        ),
        sa.Column(
            "push_enabled", sa.Boolean(), nullable=False, server_default=sa.false()
        ),
        sa.Column(
            "min_severity", sa.String(length=16), nullable=False, server_default="WARNING"
        ),
        # NULL means "all"; an empty array means the user narrowed it to none.
        sa.Column("hazards", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("provinces", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
    )

    # ---- where to push --------------------------------------------------
    op.create_table(
        "gv_device_tokens",
        sa.Column("token", sa.String(length=255), primary_key=True),
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column(
            "platform", sa.String(length=16), nullable=False, server_default="android"
        ),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("retired_reason", sa.String(length=128), nullable=True),
        sa.Column(
            "registered_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column(
            "last_seen_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
    )
    op.create_index("ix_device_token_user", "gv_device_tokens", ["user_id", "is_active"])

    # ---- what was actually attempted ------------------------------------
    op.create_table(
        "gv_alert_notifications",
        sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
        sa.Column("alert_id", sa.String(length=64), nullable=False),
        sa.Column("severity", sa.String(length=16), nullable=False),
        sa.Column("channel", sa.String(length=16), nullable=False),
        sa.Column("recipient", sa.String(length=255), nullable=False),
        sa.Column("user_id", sa.String(length=36), nullable=True),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("error", sa.Text(), nullable=True),
        sa.Column("detail", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column("sent_at", sa.DateTime(timezone=True), nullable=True),
        # The deduplication key: one delivery per alert per severity band per
        # channel per recipient. A refreshed alert cannot re-send; an escalation
        # changes `severity` and therefore does.
        sa.UniqueConstraint(
            "alert_id",
            "severity",
            "channel",
            "recipient",
            name="uq_alert_notification_identity",
        ),
    )
    op.create_index(
        "ix_alert_notification_alert", "gv_alert_notifications", ["alert_id", "created_at"]
    )
    op.create_index(
        "ix_alert_notification_status", "gv_alert_notifications", ["status", "created_at"]
    )


def downgrade() -> None:
    op.drop_index("ix_alert_notification_status", table_name="gv_alert_notifications")
    op.drop_index("ix_alert_notification_alert", table_name="gv_alert_notifications")
    op.drop_table("gv_alert_notifications")
    op.drop_index("ix_device_token_user", table_name="gv_device_tokens")
    op.drop_table("gv_device_tokens")
    op.drop_table("gv_alert_subscriptions")
