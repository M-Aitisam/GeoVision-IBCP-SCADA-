# packages/backend/app/databases/timestampdb/field.py
"""Field officer data: district assignments, report photos, alert and report read state.

Created by migration 0022_field_officer. Every table has RLS enabled with no
policy (deny-by-default for Supabase's anon/authenticated roles); the backend
connects as the table owner and enforces who sees what in /officer.
"""
from datetime import datetime
from typing import Any, Optional

from sqlalchemy import BigInteger, DateTime, ForeignKey, Index, Integer, String
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.database import Base
from app.databases.timestampdb.models import utcnow


class OfficerDistrict(Base):
    """One district a field officer is authorised for.

    A row per (officer, district) rather than a column on users: an officer can
    cover several neighbouring districts, and the assignment has its own
    history fields (who assigned it, when).
    """

    __tablename__ = "gv_officer_districts"

    user_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    region_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("gv_region_geometry_stats.region_id"), primary_key=True
    )
    assigned_by: Mapped[Optional[str]] = mapped_column(String(50), nullable=True)
    assigned_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )

    __table_args__ = (Index("ix_officer_district_region", "region_id"),)


class FieldReportPhoto(Base):
    """A photograph attached to a field report.

    Holds the Supabase Storage object path, never the bytes. The bucket is
    private; the image is served through the API, which checks access first.
    """

    __tablename__ = "gv_field_report_photos"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    report_id: Mapped[str] = mapped_column(
        String(48), ForeignKey("gv_field_reports.report_id", ondelete="CASCADE"), nullable=False
    )
    storage_path: Mapped[str] = mapped_column(String(512), nullable=False, unique=True)
    content_type: Mapped[str] = mapped_column(String(32), nullable=False)
    size_bytes: Mapped[int] = mapped_column(Integer, nullable=False)
    uploaded_by: Mapped[str] = mapped_column(String(50), nullable=False)
    uploaded_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )

    #: Colour analysis (services/photo_analysis.py, migration 0029); null = not analysed.
    analysis: Mapped[Optional[dict[str, Any]]] = mapped_column(JSONB(none_as_null=True), nullable=True)

    __table_args__ = (Index("ix_field_report_photo_report", "report_id"),)


class FieldReportDocument(Base):
    """A document attached to a field report (migration 0031): the Storage path, never the bytes."""

    __tablename__ = "gv_field_report_documents"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    report_id: Mapped[str] = mapped_column(
        String(48), ForeignKey("gv_field_reports.report_id", ondelete="CASCADE"), nullable=False
    )
    storage_path: Mapped[str] = mapped_column(String(512), nullable=False, unique=True)
    content_type: Mapped[str] = mapped_column(String(100), nullable=False)
    size_bytes: Mapped[int] = mapped_column(Integer, nullable=False)
    uploaded_by: Mapped[str] = mapped_column(String(50), nullable=False)
    uploaded_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )
    filename: Mapped[str] = mapped_column(String(200), nullable=False)

    __table_args__ = (Index("ix_field_report_document_report", "report_id"),)


class AlertRead(Base):
    """That one user has read one alert. Absence means unread.

    Per user, not a flag on the alert: two officers covering one district each
    have their own read state, and reading does not acknowledge (the operator
    action on the alert itself stays separate).
    """

    __tablename__ = "gv_alert_reads"

    user_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    alert_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("gv_alerts.alert_id", ondelete="CASCADE"), primary_key=True
    )
    read_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )


class FieldReportRead(Base):
    """When one reviewer last read one report's notification (migration 0025).

    A report is unread for this user while there is no row, or while the row is
    older than the report's updated_at: every workflow move touches updated_at,
    so a report an administrator returns to the operators is news again.
    """

    __tablename__ = "gv_field_report_reads"

    user_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    report_id: Mapped[str] = mapped_column(
        String(48), ForeignKey("gv_field_reports.report_id", ondelete="CASCADE"), primary_key=True
    )
    read_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )
