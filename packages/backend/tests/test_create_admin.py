# packages/backend/tests/test_create_admin.py
"""Argument and password handling for the administrator bootstrap script.

No database: the upsert itself is one SQLAlchemy round trip and is covered by
actually running the script. What is worth pinning down here is everything that
decides *whether* an account gets created — the password rules in particular,
because a script that quietly accepted a weak or silently-truncated password
would hand out an administrator account that the register endpoint would have
refused.
"""
from __future__ import annotations

import pytest

from app.core.security import BCRYPT_MAX_BYTES
from scripts.create_admin import (
    MIN_PASSWORD_LENGTH,
    _parse_args,
    _read_password,
)


class TestArguments:
    def test_email_is_required(self):
        with pytest.raises(SystemExit):
            _parse_args([])

    def test_defaults_to_admin_with_no_team(self):
        args = _parse_args(["--email", "admin@example.com"])
        assert args.role == "admin"
        assert args.team is None
        assert args.reset_password is False
        # Username is derived from the email later, not guessed here.
        assert args.username is None

    def test_rejects_a_role_the_api_would_reject(self):
        # Anything outside VALID_ROLES must fail here rather than write a row
        # that no role check would ever match.
        with pytest.raises(SystemExit):
            _parse_args(["--email", "a@example.com", "--role", "superuser"])

    def test_rejects_an_unknown_team(self):
        with pytest.raises(SystemExit):
            _parse_args(["--email", "a@example.com", "--team", "nonexistent"])

    def test_accepts_a_lesser_role(self):
        # The script is named for its usual job but is the only way to set any
        # role before the first admin exists.
        assert _parse_args(["--email", "a@example.com", "--role", "viewer"]).role == "viewer"


class TestPassword:
    def test_read_from_environment(self, monkeypatch):
        monkeypatch.setenv("ADMIN_PASSWORD", "Long-Enough-Password1")
        assert _read_password(confirm=True) == "Long-Enough-Password1"

    def test_no_default_when_absent_and_not_interactive(self, monkeypatch):
        # The failure mode this guards against is a default password: the script
        # must refuse rather than invent one.
        monkeypatch.delenv("ADMIN_PASSWORD", raising=False)
        monkeypatch.setattr("sys.stdin.isatty", lambda: False)
        with pytest.raises(SystemExit) as exc:
            _read_password(confirm=False)
        assert "ADMIN_PASSWORD" in str(exc.value)

    def test_rejects_a_password_shorter_than_the_api_allows(self, monkeypatch):
        monkeypatch.setenv("ADMIN_PASSWORD", "a" * (MIN_PASSWORD_LENGTH - 1))
        with pytest.raises(SystemExit) as exc:
            _read_password(confirm=False)
        assert str(MIN_PASSWORD_LENGTH) in str(exc.value)

    def test_accepts_the_shortest_allowed_password(self, monkeypatch):
        # Shortest value that still clears the complexity rule.
        shortest = ("Kq7" + "rTvW9xYz2mNp")[:MIN_PASSWORD_LENGTH]
        monkeypatch.setenv("ADMIN_PASSWORD", shortest)
        assert len(_read_password(confirm=False)) == MIN_PASSWORD_LENGTH

    def test_rejects_a_password_bcrypt_would_silently_truncate(self, monkeypatch):
        monkeypatch.setenv("ADMIN_PASSWORD", "a" * (BCRYPT_MAX_BYTES + 1))
        with pytest.raises(SystemExit) as exc:
            _read_password(confirm=False)
        assert str(BCRYPT_MAX_BYTES) in str(exc.value)

    def test_byte_limit_is_measured_in_bytes_not_characters(self, monkeypatch):
        # 40 three-byte characters is 120 bytes: well within any character
        # count, well past bcrypt's ceiling. Measuring characters here would
        # store a password whose last 16 characters do not matter.
        monkeypatch.setenv("ADMIN_PASSWORD", "ن" * 40)
        with pytest.raises(SystemExit):
            _read_password(confirm=False)

    def test_prompts_when_the_environment_has_nothing(self, monkeypatch):
        monkeypatch.delenv("ADMIN_PASSWORD", raising=False)
        monkeypatch.setattr("sys.stdin.isatty", lambda: True)
        monkeypatch.setattr("getpass.getpass", lambda *_: "Prompted-Password1")
        assert _read_password(confirm=True) == "Prompted-Password1"

    def test_mismatched_confirmation_aborts(self, monkeypatch):
        monkeypatch.delenv("ADMIN_PASSWORD", raising=False)
        monkeypatch.setattr("sys.stdin.isatty", lambda: True)
        answers = iter(["first-password", "second-password"])
        monkeypatch.setattr("getpass.getpass", lambda *_: next(answers))
        with pytest.raises(SystemExit) as exc:
            _read_password(confirm=True)
        assert "did not match" in str(exc.value)
