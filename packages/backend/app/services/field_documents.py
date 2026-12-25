# packages/backend/app/services/field_documents.py
"""Documents attached to field reports: which files are accepted.

Storage itself (private bucket, service-role key, signed URLs) is shared with
the photos: see services/field_photos. As there, a file is judged by its bytes,
never by its name or the client's Content-Type.
"""
from __future__ import annotations

import io
import re
import uuid
import zipfile
from typing import Optional

from app.core.config import settings
from app.services import field_photos

MAX_DOCUMENT_BYTES = 10 * 1024 * 1024
MAX_DOCUMENTS_PER_REPORT = 5

PDF = "application/pdf"
DOC = "application/msword"
DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
EXTENSION = {PDF: "pdf", DOC: "doc", DOCX: "docx", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp"}

_OLE = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"


class InvalidDocument(ValueError):
    """Not an accepted document, or too large."""


def _is_docx(data: bytes) -> bool:
    """A Word file: Excel, PowerPoint and plain zips share the leading bytes, and macros are refused."""
    try:
        names = set(zipfile.ZipFile(io.BytesIO(data)).namelist())
    except (zipfile.BadZipFile, ValueError, NotImplementedError):
        return False
    return "word/document.xml" in names and not any(n.lower().endswith("vbaproject.bin") for n in names)


def sniff(data: bytes) -> Optional[str]:
    if data.startswith(b"%PDF-"):
        return PDF
    # Old Office files share one container; only Word's has a WordDocument stream.
    if data.startswith(_OLE) and "WordDocument".encode("utf-16-le") in data:
        return DOC
    if data.startswith(b"PK\x03\x04") and _is_docx(data):
        return DOCX
    return field_photos.sniff_image_type(data)


def validate(data: bytes) -> str:
    if not data:
        raise InvalidDocument("the file is empty")
    if len(data) > MAX_DOCUMENT_BYTES:
        raise InvalidDocument(f"documents are limited to {MAX_DOCUMENT_BYTES // (1024 * 1024)} MB")
    content_type = sniff(data)
    if content_type is None:
        raise InvalidDocument("only PDF, DOC, DOCX, JPEG, PNG and WebP files are accepted")
    return content_type


def clean_filename(name: Optional[str], content_type: str) -> str:
    """The officer's file name, safe to show and to send in a header, with the extension its bytes call for."""
    base = re.split(r"[\\/]", name or "")[-1]
    base = re.sub(r'[\x00-\x1f\x7f<>:"|?*]', "", base).strip(" .")
    stem, dot, ext = base.rpartition(".")
    wanted = EXTENSION[content_type]
    if dot and ext.lower() in (*EXTENSION.values(), "jpeg"):
        if ext.lower() == wanted or (wanted == "jpg" and ext.lower() == "jpeg"):
            wanted = ext
        base = stem
    return f"{(base or 'document')[:180]}.{wanted}"


async def upload(report_id: str, data: bytes) -> field_photos.StoredPhoto:
    content_type = validate(data)
    path = f"{report_id}/{uuid.uuid4().hex}.{EXTENSION[content_type]}"
    await field_photos.put_object(path, data, content_type, bucket=settings.FIELD_DOCUMENT_BUCKET)
    return field_photos.StoredPhoto(storage_path=path, content_type=content_type, size_bytes=len(data))
