# packages/backend/scripts/check_photo_storage.py
"""Check field-report photo storage end to end against the real Supabase project.

    python -m scripts.check_photo_storage

Ensures the private bucket exists, uploads a 1x1 PNG, signs a URL for it,
fetches that URL like a browser would, confirms the bucket refuses anonymous
reads, then deletes the test object. Exits 1 on the first failure.
Prints no secrets.
"""
from __future__ import annotations

import asyncio
import base64
import sys

import httpx

from app.core.config import settings
from app.services import field_photos

PIXEL = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
)


def fail(msg: str) -> None:
    print(f"FAIL  {msg}")
    sys.exit(1)


async def main() -> None:
    if not settings.photo_storage_configured:
        fail("not configured: set SUPABASE_SERVICE_ROLE_KEY (and SUPABASE_URL if DATABASE_URL is not Supabase)")
    print(f"ok    configured for {settings.SUPABASE_URL}, bucket '{settings.FIELD_PHOTO_BUCKET}'")
    try:
        print(f"ok    bucket: {await field_photos.ensure_bucket()}")
        stored = await field_photos.upload("_selfcheck", PIXEL)
        print(f"ok    uploaded {stored.storage_path} ({stored.size_bytes} bytes)")
        try:
            signed = await field_photos.signed_urls([stored.storage_path], expires_in=60)
            url = signed.get(stored.storage_path)
            if not url:
                fail("could not sign a URL")
            async with httpx.AsyncClient(timeout=20) as http:
                got = await http.get(url)
                if got.status_code != 200 or got.content != PIXEL:
                    fail(f"signed URL answered {got.status_code}")
                print("ok    signed URL serves the photo")
                public = f"{settings.SUPABASE_URL.rstrip('/')}/storage/v1/object/public/{settings.FIELD_PHOTO_BUCKET}/{stored.storage_path}"
                anon = await http.get(public)
                if anon.status_code == 200:
                    fail("the bucket is PUBLIC: anyone with the path can read photos")
                print(f"ok    anonymous public read refused ({anon.status_code})")
        finally:
            await field_photos.delete(stored.storage_path)
            print("ok    test object deleted")
    except field_photos.PhotoStorageUnavailable as exc:
        fail(str(exc))
    print("PASS  photo storage works")


if __name__ == "__main__":
    asyncio.run(main())
