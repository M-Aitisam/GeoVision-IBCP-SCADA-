# packages/backend/app/services/photo_analysis.py
"""Flood / drought hint from the colours of one field photo.

v2 heuristic; future: CNN classifier. Nothing here is trained: it counts
pixels. Clearly blue pixels, and very dark greyish ones that lean blue, count
as water; brown or yellow ones count as drought stress. The result is a hint
for the reviewer, never a verdict, and it changes neither the report's category
nor its status. Known blind spots:

* muddy flood water is brown, so it reads as drought stress;
* pale, grey or green water is not blue enough, so it is missed;
* bluish shadows and night photos can still read as water;
* bare soil, ripe wheat, wood and skin are brown or yellow.

The top third of the photo is left out: outdoors it is mostly sky, and a blue
sky would otherwise make nearly every photo a flood.
"""
from __future__ import annotations

import io
from typing import Any

from PIL import Image, ImageOps

METHOD = "pixel-heuristic-v2"
SAMPLE_SIZE = 128
SKY_FRACTION = 1 / 3
#: Share of the examined pixels a class needs before it becomes the label.
#: Flood needs more, to cut false alarms from shadows and dark leaves.
FLOOD_THRESHOLD = 0.50
DROUGHT_THRESHOLD = 0.35
#: 30% saturation on Pillow's 0-255 scale: above it a hue is a real colour.
MIN_WATER_SATURATION = 0.30 * 255
MAX_DARK_VALUE = 50
#: PNG and WebP are decoded at full size, so a small file can expand to
#: gigabytes. JPEG is decoded at reduced scale and does not need this cap.
MAX_FULL_DECODE_PIXELS = 40_000_000


class PhotoNotAnalysable(ValueError):
    """The image could not be decoded."""


def _hue(degrees: float) -> int:
    return round(degrees / 360 * 255)


def _is_water(h: int, s: int, v: int, *, red: int, blue: int) -> bool:
    if s > MIN_WATER_SATURATION:
        return _hue(170) <= h <= _hue(260)
    # Dark alone is not water: shadows and dark leaves are dark too.
    return v <= MAX_DARK_VALUE and blue > red


def _is_drought(h: int, s: int, v: int) -> bool:
    return _hue(18) <= h <= _hue(62) and s >= 50 and v >= 64


def _sample(data: bytes) -> Image.Image:
    """The photo below the sky, small, upright and in RGB."""
    try:
        with Image.open(io.BytesIO(data)) as img:
            if img.format == "JPEG":
                img.draft("RGB", (SAMPLE_SIZE * 2, SAMPLE_SIZE * 2))
            elif img.width * img.height > MAX_FULL_DECODE_PIXELS:
                raise PhotoNotAnalysable("the image has too many pixels")
            img.thumbnail((SAMPLE_SIZE * 2, SAMPLE_SIZE * 2))
            # Phones store the rotation in EXIF; the sky must end up on top.
            upright = ImageOps.exif_transpose(img).convert("RGB")
    except PhotoNotAnalysable:
        raise
    except Exception as exc:  # noqa: BLE001 - Pillow raises many types on bad files
        raise PhotoNotAnalysable(f"the image could not be read ({type(exc).__name__})") from None
    upright.thumbnail((SAMPLE_SIZE, SAMPLE_SIZE))
    return upright.crop((0, int(upright.height * SKY_FRACTION), upright.width, upright.height))


def analyse(data: bytes) -> dict[str, Any]:
    """`{water_share, drought_share, label, method}`; shares are 0 to 1."""
    sample = _sample(data)
    rgb, raw = sample.tobytes(), sample.convert("HSV").tobytes()
    total = len(raw) // 3
    water = drought = 0
    for i in range(0, total * 3, 3):
        h, s, v = raw[i], raw[i + 1], raw[i + 2]
        if _is_water(h, s, v, red=rgb[i], blue=rgb[i + 2]):
            water += 1
        elif _is_drought(h, s, v):
            drought += 1
    water_share, drought_share = water / total, drought / total
    label = "normal"
    if water_share >= FLOOD_THRESHOLD:
        label = "flood"
    elif drought_share >= DROUGHT_THRESHOLD and drought_share > water_share:
        label = "drought"
    return {"water_share": round(water_share, 3), "drought_share": round(drought_share, 3),
            "label": label, "method": METHOD}
