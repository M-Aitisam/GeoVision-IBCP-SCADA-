# packages/backend/app/services/field_photos.py
"""Field report photographs in Supabase Storage.

The bucket is private. The backend uploads and downloads with the service-role
key over the Storage REST API; the browser never receives that key or a
public URL. After the API has checked the caller may see the report, it hands
out short-lived signed URLs (one object each, FIELD_PHOTO_SIGNED_URL_TTL) so
the browser loads photos straight from Storage; the authenticated proxy route
remains as the fallback when signing fails or a URL has expired.

Storage RLS: the app's users are not Supabase Auth users, so storage.objects
carries no policies for anon/authenticated (deny by default). Uploads are
gated by the API to field officers on their own pending reports; reads to the
report's author and operators/admins.

Images are validated by their leading bytes, not by the filename or the
client's Content-Type, and capped in size, so the bucket only ever holds
JPEG, PNG or WebP.
"""
from __future__ import annotations

import logging
import uuid
from dataclasses import dataclass
from typing import Optional

import httpx

from app.core.config import settings

MAX_PHOTO_BYTES = 5 * 1024 * 1024
MAX_PHOTOS_PER_REPORT = 5
TIMEOUT_SECONDS = 20.0

logger = logging.getLogger(__name__)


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


def _storage_root() -> tuple[str, dict[str, str]]:
    """The Storage API root and the service-role headers."""
    if not settings.photo_storage_configured:
        raise PhotoStorageUnavailable(
            "photo storage is not configured on the server (SUPABASE_URL and "
            "SUPABASE_SERVICE_ROLE_KEY); the report was saved without photos"
        )
    key = settings.SUPABASE_SERVICE_ROLE_KEY or ""
    return (settings.SUPABASE_URL or "").rstrip("/") + "/storage/v1", {"Authorization": f"Bearer {key}", "apikey": key}


def _base(bucket: Optional[str] = None) -> tuple[str, dict[str, str]]:
    root, headers = _storage_root()
    return f"{root}/object/{bucket or settings.FIELD_PHOTO_BUCKET}", headers


async def upload(report_id: str, data: bytes, *, client: Optional[httpx.AsyncClient] = None) -> StoredPhoto:
    content_type = validate(data)
    path = f"{report_id}/{uuid.uuid4().hex}.{_EXTENSION[content_type]}"
    await put_object(path, data, content_type, client=client)
    return StoredPhoto(storage_path=path, content_type=content_type, size_bytes=len(data))


async def put_object(path: str, data: bytes, content_type: str, *, bucket: Optional[str] = None,
                     client: Optional[httpx.AsyncClient] = None) -> None:
    """Store one already validated object. `bucket` defaults to the photo bucket."""
    url, headers = _base(bucket)
    owned = client is None
    client = client or httpx.AsyncClient(timeout=TIMEOUT_SECONDS)
    try:
        response = await client.post(
            f"{url}/{path}", content=data,
            headers={**headers, "Content-Type": content_type, "x-upsert": "false"},
        )
    except httpx.HTTPError as exc:
        raise PhotoStorageUnavailable(f"file upload failed: {type(exc).__name__}") from None
    finally:
        if owned:
            await client.aclose()
    if response.status_code >= 300:
        # The body can echo request details; only the status is surfaced.
        raise PhotoStorageUnavailable(f"file upload failed: storage answered {response.status_code}")


async def download(storage_path: str, *, bucket: Optional[str] = None,
                   client: Optional[httpx.AsyncClient] = None) -> bytes:
    url, headers = _base(bucket)
    owned = client is None
    client = client or httpx.AsyncClient(timeout=TIMEOUT_SECONDS)
    try:
        response = await client.get(f"{url}/{storage_path}", headers=headers)
    except httpx.HTTPError as exc:
        raise PhotoStorageUnavailable(f"file download failed: {type(exc).__name__}") from None
    finally:
        if owned:
            await client.aclose()
    if response.status_code >= 300:
        raise PhotoStorageUnavailable(f"file download failed: storage answered {response.status_code}")
    return response.content


async def delete(storage_path: str, *, bucket: Optional[str] = None,
                 client: Optional[httpx.AsyncClient] = None) -> None:
    url, headers = _base(bucket)
    owned = client is None
    client = client or httpx.AsyncClient(timeout=TIMEOUT_SECONDS)
    try:
        response = await client.delete(f"{url}/{storage_path}", headers=headers)
    except httpx.HTTPError as exc:
        raise PhotoStorageUnavailable(f"file delete failed: {type(exc).__name__}") from None
    finally:
        if owned:
            await client.aclose()
    if response.status_code >= 300:
        raise PhotoStorageUnavailable(f"file delete failed: storage answered {response.status_code}")


async def signed_urls(storage_paths: list[str], *, expires_in: Optional[int] = None, bucket: Optional[str] = None,
                      client: Optional[httpx.AsyncClient] = None) -> dict[str, str]:
    """Short-lived URLs the browser can load directly from Storage, by path.

    Called only after the caller's access to the report has been checked. One
    request signs every photo of a report. Never raises: on any failure the
    result is empty (or partial) and the caller falls back to the proxy route,
    so a Storage hiccup costs speed, not the report page.
    """
    if not storage_paths or not settings.photo_storage_configured:
        return {}
    root, headers = _storage_root()
    ttl = expires_in or settings.FIELD_PHOTO_SIGNED_URL_TTL
    owned = client is None
    client = client or httpx.AsyncClient(timeout=TIMEOUT_SECONDS)
    try:
        response = await client.post(f"{root}/object/sign/{bucket or settings.FIELD_PHOTO_BUCKET}",
                                     json={"expiresIn": ttl, "paths": storage_paths}, headers=headers)
        if response.status_code >= 300:
            logger.warning("photo signing failed: storage answered %s", response.status_code)
            return {}
        items = response.json()
    except (httpx.HTTPError, ValueError) as exc:
        logger.warning("photo signing failed: %s", type(exc).__name__)
        return {}
    finally:
        if owned:
            await client.aclose()
    out: dict[str, str] = {}
    for item in items if isinstance(items, list) else []:
        signed, path = item.get("signedURL"), item.get("path")
        if signed and path and not item.get("error"):
            # Storage answers with a path relative to /storage/v1.
            out[path] = signed if signed.startswith("http") else root + signed
    return out


async def ensure_bucket(*, client: Optional[httpx.AsyncClient] = None) -> str:
    """Create the photo bucket if it is missing and keep it private.

    Idempotent; migration 0022 normally creates it. Returns what happened:
    "exists", "created" or "made_private". Raises PhotoStorageUnavailable.
    """
    root, headers = _storage_root()
    bucket = settings.FIELD_PHOTO_BUCKET
    spec = {"public": False, "file_size_limit": MAX_PHOTO_BYTES, "allowed_mime_types": list(_EXTENSION)}
    owned = client is None
    client = client or httpx.AsyncClient(timeout=TIMEOUT_SECONDS)
    try:
        got = await client.get(f"{root}/bucket/{bucket}", headers=headers)
        if got.status_code == 200:
            if got.json().get("public"):
                put = await client.put(f"{root}/bucket/{bucket}", json=spec, headers=headers)
                if put.status_code >= 300:
                    raise PhotoStorageUnavailable(f"could not make the bucket private: storage answered {put.status_code}")
                return "made_private"
            return "exists"
        if got.status_code in (401, 403):
            raise PhotoStorageUnavailable(
                f"storage refused the service-role key ({got.status_code}); check SUPABASE_SERVICE_ROLE_KEY")
        made = await client.post(f"{root}/bucket", json={"id": bucket, "name": bucket, **spec}, headers=headers)
        if made.status_code >= 300 and "already exists" not in made.text.lower():
            raise PhotoStorageUnavailable(f"could not create the bucket: storage answered {made.status_code}")
        return "created"
    except httpx.HTTPError as exc:
        raise PhotoStorageUnavailable(f"storage unreachable: {type(exc).__name__}") from None
    finally:
        if owned:
            await client.aclose()
