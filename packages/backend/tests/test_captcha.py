"""Self-hosted alphanumeric CAPTCHA: generation, rendering, verification.

Runs the real create/verify code against an in-memory store, so the
one-guess-per-code and expiry rules are tested as written, not mocked.
"""
from __future__ import annotations

import asyncio
import base64
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException

from app.core import captcha
from app.db.models import CaptchaChallenge


class _Store:
    """Just the AsyncSession surface captcha.py uses."""

    def __init__(self):
        self.rows: dict[str, CaptchaChallenge] = {}

    async def execute(self, stmt):  # expired-row cleanup; nothing to model
        return None

    def add(self, obj):
        self.rows[obj.id] = obj

    async def commit(self):
        return None

    async def get(self, model, key):
        return self.rows.get(key)

    async def delete(self, obj):
        self.rows.pop(obj.id, None)


def _run(coro):
    return asyncio.run(coro)


@pytest.fixture
def store():
    return _Store()


def _issue(store, monkeypatch, code="K7QW3N"):
    monkeypatch.setattr(captcha, "generate_code", lambda: code)
    return _run(captcha.create_challenge(store))


def test_challenge_stores_only_a_hash_of_the_answer(store, monkeypatch):
    issued = _issue(store, monkeypatch)
    row = store.rows[issued["captcha_id"]]
    assert "K7QW3N" not in row.answer_hash
    assert len(row.answer_hash) == 64
    assert "answer" not in issued and "code" not in issued


def test_image_does_not_contain_the_code_as_text(store, monkeypatch):
    issued = _issue(store, monkeypatch)
    assert issued["image"].startswith("data:image/svg+xml;base64,")
    svg = base64.b64decode(issued["image"].split(",", 1)[1]).decode()
    assert "<text" not in svg
    assert "K7QW3N" not in svg


def test_every_render_differs_even_for_the_same_code():
    assert captcha.render_svg("ABC234") != captcha.render_svg("ABC234")


def test_every_alphabet_character_has_a_glyph():
    assert set(captcha.ALPHABET) <= set(captcha._GLYPHS)
    assert not set("IO01") & set(captcha.ALPHABET)


def test_generated_codes_vary_and_use_the_alphabet():
    codes = {captcha.generate_code() for _ in range(50)}
    assert len(codes) > 45
    assert all(len(c) == captcha.CODE_LENGTH and set(c) <= set(captcha.ALPHABET) for c in codes)


def test_correct_answer_passes_case_and_space_insensitive(store, monkeypatch):
    issued = _issue(store, monkeypatch)
    _run(captcha.verify_captcha(store, issued["captcha_id"], " k7q w3n "))


def test_correct_answer_is_single_use(store, monkeypatch):
    issued = _issue(store, monkeypatch)
    _run(captcha.verify_captcha(store, issued["captcha_id"], "K7QW3N"))
    with pytest.raises(HTTPException) as err:
        _run(captcha.verify_captcha(store, issued["captcha_id"], "K7QW3N"))
    assert err.value.status_code == 400


def test_wrong_answer_burns_the_code(store, monkeypatch):
    """One guess per code: after a miss, even the right answer is refused."""
    issued = _issue(store, monkeypatch)
    with pytest.raises(HTTPException):
        _run(captcha.verify_captcha(store, issued["captcha_id"], "WRONG1"))
    assert issued["captcha_id"] not in store.rows
    with pytest.raises(HTTPException):
        _run(captcha.verify_captcha(store, issued["captcha_id"], "K7QW3N"))


def test_expired_code_is_refused(store, monkeypatch):
    issued = _issue(store, monkeypatch)
    store.rows[issued["captcha_id"]].expires_at = datetime.now(timezone.utc) - timedelta(seconds=1)
    with pytest.raises(HTTPException) as err:
        _run(captcha.verify_captcha(store, issued["captcha_id"], "K7QW3N"))
    assert "expired" in err.value.detail.lower()


def test_answer_for_one_challenge_does_not_open_another(store, monkeypatch):
    first = _issue(store, monkeypatch, code="AAAAAA")
    second = _issue(store, monkeypatch, code="BBBBBB")
    with pytest.raises(HTTPException):
        _run(captcha.verify_captcha(store, second["captcha_id"], "AAAAAA"))
    _run(captcha.verify_captcha(store, first["captcha_id"], "AAAAAA"))


@pytest.mark.parametrize("cid,answer", [(None, "X"), ("id", None), ("", ""), ("  ", "  ")])
def test_missing_id_or_answer_is_refused(store, cid, answer):
    with pytest.raises(HTTPException) as err:
        _run(captcha.verify_captcha(store, cid, answer))
    assert err.value.status_code == 400


def test_oversized_input_is_refused_without_a_lookup(store):
    with pytest.raises(HTTPException):
        _run(captcha.verify_captcha(store, "x" * 500, "A"))
    with pytest.raises(HTTPException):
        _run(captcha.verify_captcha(store, "id", "A" * 500))
