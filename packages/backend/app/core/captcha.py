# packages/backend/app/core/captcha.py
"""Self-hosted alphanumeric CAPTCHA for the sign-in and register forms.

A challenge is a random code drawn as a distorted SVG image. The user types the
code back; the backend checks it before any credential is looked at.

Properties that make it a real check rather than decoration:

- **The answer never reaches the browser as text.** Characters are drawn from
  a hand-authored stroke font as SVG <path> outlines with randomised geometry,
  never as <text>, so the code is not in the page source or the DOM.
- **Only an HMAC of the answer is stored**, keyed with SECRET_KEY, in
  `auth_captcha_challenges`. A database read does not reveal the code.
- **One guess per code.** The challenge row is deleted on its first
  verification attempt whether the answer is right or wrong, so a code cannot
  be brute-forced, replayed, or reused for a second sign-in.
- **Short-lived.** Codes expire after CHALLENGE_TTL_SECONDS.
- **No bypass.** There is no flag, role or environment that skips the check.

No image library is needed: the SVG is assembled from strings, which keeps the
serverless bundle unchanged.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import random
import secrets
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import HTTPException, status
from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.db.models import CaptchaChallenge

# Unambiguous characters only: no I/1, O/0.
ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
CODE_LENGTH = 6
CHALLENGE_TTL_SECONDS = 300
MAX_ANSWER_LENGTH = 32
MAX_ID_LENGTH = 64

WIDTH, HEIGHT = 200, 64

# Stroke font. Each glyph is a list of polylines on a 10 x 14 grid (y down).
_GLYPHS: dict[str, list[list[tuple[float, float]]]] = {
    "A": [[(0, 14), (5, 0), (10, 14)], [(2, 8), (8, 8)]],
    "B": [[(0, 0), (0, 14), (7, 14), (10, 11), (10, 9), (7, 7), (0, 7)],
          [(0, 0), (6, 0), (9, 2), (9, 5), (6, 7)]],
    "C": [[(10, 2), (7, 0), (3, 0), (0, 3), (0, 11), (3, 14), (7, 14), (10, 12)]],
    "D": [[(0, 0), (0, 14), (6, 14), (10, 10), (10, 4), (6, 0), (0, 0)]],
    "E": [[(10, 0), (0, 0), (0, 14), (10, 14)], [(0, 7), (7, 7)]],
    "F": [[(10, 0), (0, 0), (0, 14)], [(0, 7), (7, 7)]],
    "G": [[(10, 2), (7, 0), (3, 0), (0, 3), (0, 11), (3, 14), (7, 14), (10, 11),
           (10, 8), (6, 8)]],
    "H": [[(0, 0), (0, 14)], [(10, 0), (10, 14)], [(0, 7), (10, 7)]],
    "J": [[(3, 0), (10, 0)], [(8, 0), (8, 11), (5, 14), (2, 14), (0, 11)]],
    "K": [[(0, 0), (0, 14)], [(10, 0), (0, 8)], [(3, 6), (10, 14)]],
    "L": [[(0, 0), (0, 14), (10, 14)]],
    "M": [[(0, 14), (0, 0), (5, 8), (10, 0), (10, 14)]],
    "N": [[(0, 14), (0, 0), (10, 14), (10, 0)]],
    "P": [[(0, 14), (0, 0), (7, 0), (10, 2), (10, 5), (7, 7), (0, 7)]],
    "Q": [[(3, 0), (7, 0), (10, 3), (10, 11), (7, 14), (3, 14), (0, 11), (0, 3), (3, 0)],
          [(6, 10), (10, 15)]],
    "R": [[(0, 14), (0, 0), (7, 0), (10, 2), (10, 5), (7, 7), (0, 7)], [(4, 7), (10, 14)]],
    "S": [[(10, 2), (7, 0), (3, 0), (0, 2), (0, 5), (3, 7), (7, 7), (10, 9), (10, 12),
           (7, 14), (3, 14), (0, 12)]],
    "T": [[(0, 0), (10, 0)], [(5, 0), (5, 14)]],
    "U": [[(0, 0), (0, 11), (3, 14), (7, 14), (10, 11), (10, 0)]],
    "V": [[(0, 0), (5, 14), (10, 0)]],
    "W": [[(0, 0), (2, 14), (5, 6), (8, 14), (10, 0)]],
    "X": [[(0, 0), (10, 14)], [(10, 0), (0, 14)]],
    "Y": [[(0, 0), (5, 7), (10, 0)], [(5, 7), (5, 14)]],
    "Z": [[(0, 0), (10, 0), (0, 14), (10, 14)]],
    "2": [[(0, 3), (3, 0), (7, 0), (10, 3), (10, 6), (0, 14), (10, 14)]],
    "3": [[(0, 2), (3, 0), (7, 0), (10, 2), (10, 5), (7, 7), (4, 7)],
          [(7, 7), (10, 9), (10, 12), (7, 14), (3, 14), (0, 12)]],
    "4": [[(7, 14), (7, 0), (0, 10), (10, 10)]],
    "5": [[(10, 0), (1, 0), (0, 6), (6, 6), (10, 9), (10, 12), (7, 14), (3, 14), (0, 12)]],
    "6": [[(9, 1), (6, 0), (3, 0), (0, 4), (0, 11), (3, 14), (7, 14), (10, 11), (10, 9),
           (7, 7), (3, 7), (0, 9)]],
    "7": [[(0, 0), (10, 0), (4, 14)]],
    "8": [[(3, 7), (0, 5), (0, 2), (3, 0), (7, 0), (10, 2), (10, 5), (7, 7), (3, 7),
           (0, 9), (0, 12), (3, 14), (7, 14), (10, 12), (10, 9), (7, 7)]],
    "9": [[(10, 5), (7, 7), (3, 7), (0, 5), (0, 2), (3, 0), (7, 0), (10, 3), (10, 10),
           (7, 14), (3, 14), (1, 13)]],
}

_INK = ["#1e3a8a", "#7c2d12", "#14532d", "#581c87", "#0f172a", "#9f1239", "#0c4a6e"]


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def generate_code() -> str:
    return "".join(secrets.choice(ALPHABET) for _ in range(CODE_LENGTH))


def _normalise(answer: str) -> str:
    return "".join(answer.split()).upper()


def _answer_hash(challenge_id: str, answer: str) -> str:
    message = f"{challenge_id}:{_normalise(answer)}".encode("utf-8")
    return hmac.new(settings.SECRET_KEY.encode("utf-8"), message, hashlib.sha256).hexdigest()


def render_svg(code: str) -> str:
    """Draw `code` as a distorted SVG. Different on every call, even for the
    same code: vertex jitter, rotation, skew, scale, colour and noise all vary."""
    rng = random.Random(secrets.randbits(64))
    f = lambda v: f"{v:.2f}"  # noqa: E731

    parts = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{WIDTH}" height="{HEIGHT}" '
        f'viewBox="0 0 {WIDTH} {HEIGHT}">',
        f'<rect width="{WIDTH}" height="{HEIGHT}" fill="#eef2f7"/>',
    ]

    def noise_curve(width_range: tuple[float, float], opacity: float) -> str:
        y0, y1 = rng.uniform(8, HEIGHT - 8), rng.uniform(8, HEIGHT - 8)
        c1 = (rng.uniform(30, 90), rng.uniform(-10, HEIGHT + 10))
        c2 = (rng.uniform(110, 170), rng.uniform(-10, HEIGHT + 10))
        return (
            f'<path d="M0 {f(y0)} C{f(c1[0])} {f(c1[1])} {f(c2[0])} {f(c2[1])} '
            f'{WIDTH} {f(y1)}" fill="none" stroke="{rng.choice(_INK)}" '
            f'stroke-width="{f(rng.uniform(*width_range))}" opacity="{opacity}"/>'
        )

    # Background clutter first, so some of it sits under the characters.
    for _ in range(36):
        parts.append(
            f'<circle cx="{f(rng.uniform(0, WIDTH))}" cy="{f(rng.uniform(0, HEIGHT))}" '
            f'r="{f(rng.uniform(0.6, 1.6))}" fill="{rng.choice(_INK)}" opacity="0.45"/>'
        )
    for _ in range(3):
        parts.append(noise_curve((0.8, 1.4), 0.5))

    step = (WIDTH - 20) / len(code)
    for i, char in enumerate(code):
        scale = rng.uniform(1.7, 2.0)
        cx = 10 + step * (i + 0.5) + rng.uniform(-2.5, 2.5)
        cy = HEIGHT / 2 + rng.uniform(-3, 3)
        angle = rng.uniform(-22, 22)
        skew = rng.uniform(-12, 12)
        d = []
        for stroke in _GLYPHS[char]:
            points = [
                (x + rng.uniform(-0.6, 0.6), y + rng.uniform(-0.6, 0.6)) for x, y in stroke
            ]
            d.append("M" + " L".join(f"{f(x)} {f(y)}" for x, y in points))
        parts.append(
            f'<path d="{" ".join(d)}" fill="none" stroke="{rng.choice(_INK)}" '
            f'stroke-width="{f(rng.uniform(1.15, 1.55))}" stroke-linecap="round" '
            f'stroke-linejoin="round" transform="translate({f(cx)} {f(cy)}) '
            f'rotate({f(angle)}) skewX({f(skew)}) scale({f(scale)}) translate(-5 -7)"/>'
        )

    # Foreground strike-throughs across the characters.
    for _ in range(2):
        parts.append(noise_curve((1.2, 2.0), 0.75))

    parts.append("</svg>")
    return "".join(parts)


async def create_challenge(db: AsyncSession) -> dict:
    """Issue a new challenge and return what the browser needs to show it."""
    await db.execute(delete(CaptchaChallenge).where(CaptchaChallenge.expires_at < _utcnow()))
    challenge_id = secrets.token_urlsafe(32)
    code = generate_code()
    db.add(
        CaptchaChallenge(
            id=challenge_id,
            answer_hash=_answer_hash(challenge_id, code),
            expires_at=_utcnow() + timedelta(seconds=CHALLENGE_TTL_SECONDS),
        )
    )
    await db.commit()
    svg = render_svg(code)
    return {
        "captcha_id": challenge_id,
        "image": "data:image/svg+xml;base64," + base64.b64encode(svg.encode()).decode(),
        "expires_in": CHALLENGE_TTL_SECONDS,
        "length": CODE_LENGTH,
    }


def _refuse(detail: str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=detail)


async def verify_captcha(
    db: AsyncSession, captcha_id: Optional[str], answer: Optional[str]
) -> None:
    """Raise HTTPException unless `answer` matches the live challenge.

    The challenge is consumed by this call whatever the outcome, so a wrong
    guess cannot be followed by another guess at the same code.
    """
    captcha_id = (captcha_id or "").strip()
    answer = (answer or "").strip()
    if not captcha_id or not answer:
        raise _refuse("Please enter the security code shown in the image.")
    if len(captcha_id) > MAX_ID_LENGTH or len(answer) > MAX_ANSWER_LENGTH:
        raise _refuse("Incorrect security code. Please try the new one.")

    challenge = await db.get(CaptchaChallenge, captcha_id)
    if challenge is None:
        # Unknown, already used, or cleaned up after expiry — indistinguishable
        # on purpose.
        raise _refuse("This security code has expired or was already used. Please try the new one.")

    expired = challenge.expires_at < _utcnow()
    expected = challenge.answer_hash
    await db.delete(challenge)
    await db.commit()

    if expired:
        raise _refuse("The security code has expired. Please try the new one.")
    if not hmac.compare_digest(expected, _answer_hash(captcha_id, answer)):
        raise _refuse("Incorrect security code. Please try the new one.")
