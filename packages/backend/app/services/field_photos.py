# packages/backend/app/services/field_photos.py
"""Field report photographs in Supabase Storage.

The bucket is private. The backend uploads and downloads with the service-role
key over the Storage REST API; the browser never receives that key or a
public URL, and every download goes through an API route that checks the
caller may see the report first.

Images are validated by their leading bytes, not by the filename or the
client's Content-Type, and capped in size, so the bucket only ever holds
JPEG, PNG or WebP.
"""
from __future__ import annotations

import uuid
from dataclasses import dataclass
from typing import Optional

import httpx

from app.core.config import settings

MAX_PHOTO_BYTES = 5 * 1024 * 1024
MAX_PHOTOS_PER_REPORT = 5
TIMEOUT_SECONDS = 20.0


class PhotoStorageUnavailable(RuntimeError):
    """Storage is not configured, or the Storage API failed."""


class InvalidPhoto(ValueError):
    """Not an accepted image, or too large."""


@dataclass(frozen=True)
class StoredPhoto:
    storage_path: str
    content_type: str
    size_bytes: int


def sniff_image_type(data: bytes) -> Optional[str]:
    """The image MIME type from the file's magic bytes, or None."""
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return None


_EXTENSION = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp"}


def validate(data: bytes) -> str:
    if not data:
        raise InvalidPhoto("the file is empty")
    if len(data) > MAX_PHOTO_BYTES:
        raise InvalidPhoto(f"photos are limited to {MAX_PHOTO_BYTES // (1024 * 1024)} MB")
    content_type = sniff_image_type(data)
    if content_type is None:
        raise InvalidPhoto("only JPEG, PNG and WebP photos are accepted")
    return content_type


def _base() -> tuple[str, dict[str, str]]:
    if not settings.photo_storage_configured:
        raise PhotoStorageUnavailable(
            "photo storage is not configured on the server (SUPABASE_URL and "
            "SUPABASE_SERVICE_ROLE_KEY); the report was saved without photos"
        )
    key = settings.SUPABASE_SERVICE_ROLE_KEY or ""
    url = (settings.SUPABASE_URL or "").rstrip("/") + "/storage/v1/object/" + settings.FIELD_PHOTO_BUCKET
    return url, {"Authorization": f"Bearer {key}", "apikey": key}


async def upload(report_id: str, data: bytes, *, client: Optional[httpx.AsyncClient] = None) -> StoredPhoto:
    content_type = validate(data)
    url, headers = _base()
    path = f"{report_id}/{uuid.uuid4().hex}.{_EXTENSION[content_type]}"
    owned = client is None
    client = client or httpx.AsyncClient(timeout=TIMEOUT_SECONDS)
    try:
        response = await client.post(
            f"{url}/{path}", content=data,
            headers={**headers, "Content-Type": content_type, "x-upsert": "false"},
        )
    except httpx.HTTPError as exc:
        raise PhotoStorageUnavailable(f"photo upload failed: {type(exc).__name__}") from None
    finally:
        if owned:
            await client.aclose()
    if response.status_code >= 300:
        # The body can echo request details; only the status is surfaced.
        raise PhotoStorageUnavailable(f"photo upload failed: storage answered {response.status_code}")
    return StoredPhoto(storage_path=path, content_type=content_type, size_bytes=len(data))


async def download(storage_path: str, *, client: Optional[httpx.AsyncClient] = None) -> bytes:
    url, headers = _base()
    owned = client is None
    client = client or httpx.AsyncClient(timeout=TIMEOUT_SECONDS)
    try:
        response = await client.get(f"{url}/{storage_path}", headers=headers)
    except httpx.HTTPError as exc:
        raise PhotoStorageUnavailable(f"photo download failed: {type(exc).__name__}") from None
    finally:
        if owned:
            await client.aclose()
    if response.status_code >= 300:
        raise PhotoStorageUnavailable(f"photo download failed: storage answered {response.status_code}")
    return response.content
