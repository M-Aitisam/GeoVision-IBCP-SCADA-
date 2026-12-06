"""Permanent deletion, username reuse and strict validation."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.api.v1.endpoints.auth import (
    ChangePasswordRequest,
    CreateUserRequest,
    UpdateUserRequest,
    validate_full_name,
)
from app.core.deps import token_matches_account
from app.db.models import User
from app.main import app


def _user(uid="new-id", created=datetime(2026, 12, 1, tzinfo=timezone.utc)) -> User:
    return User(id=uid, username="chand", email="c@org.pk", role="user", is_active=True, created_at=created)


# --- a reused username never inherits the old account's tokens -------------------


def test_a_token_for_the_deleted_account_does_not_open_the_new_one():
    assert token_matches_account({"sub": "chand", "uid": "old-id"}, _user("new-id")) is False


def test_a_token_for_this_account_is_accepted():
    assert token_matches_account({"sub": "chand", "uid": "new-id"}, _user("new-id")) is True


def test_a_legacy_token_issued_before_the_account_existed_is_refused():
    created = datetime(2026, 12, 1, tzinfo=timezone.utc)
    before = (created - timedelta(hours=1)).timestamp()
    after = (created + timedelta(hours=1)).timestamp()
    assert token_matches_account({"sub": "chand", "iat": before}, _user(created=created)) is False
    assert token_matches_account({"sub": "chand", "iat": after}, _user(created=created)) is True


# --- strict request models ------------------------------------------------------------

_GOOD = {"username": "field.ali7", "email": "ali@punjab.gov.pk", "password": "Kite7Lantern2Mosaic", "role": "operator"}


def test_unknown_fields_are_refused():
    with pytest.raises(ValidationError):
        CreateUserRequest(**_GOOD, is_active=True)
    with pytest.raises(ValidationError):
        UpdateUserRequest(username="ok_name", hashed_password="x")
    with pytest.raises(ValidationError):
        ChangePasswordRequest(current_password="a", new_password="Kite7Lantern2Mosaic", role="admin")


def test_surrounding_whitespace_is_trimmed_and_email_lower_cased():
    req = CreateUserRequest(**{**_GOOD, "username": "  field.ali7 ", "email": " Ali@Punjab.gov.pk "})
    assert (req.username, req.email) == ("field.ali7", "ali@punjab.gov.pk")


@pytest.mark.parametrize("username", ["ab", "_leading", "has space", "<script>", "a" * 51, "ali;drop"])
def test_bad_usernames_are_refused(username):
    with pytest.raises(ValidationError):
        CreateUserRequest(**{**_GOOD, "username": username})


@pytest.mark.parametrize("username", ["john123", "ali_99", "field.ali7", "7up_team", "A1b"])
def test_usernames_mixing_letters_and_digits_are_accepted(username):
    assert CreateUserRequest(**{**_GOOD, "username": username}).username == username


@pytest.mark.parametrize("username", ["johnsmith", "ali_khan", "12345", "2024_99", "field.ali"])
def test_usernames_of_only_letters_or_only_digits_are_refused(username):
    with pytest.raises(ValidationError, match="letters and digits"):
        CreateUserRequest(**{**_GOOD, "username": username})


def test_a_rename_is_held_to_the_username_rule_but_an_omitted_username_is_not():
    with pytest.raises(ValidationError, match="letters and digits"):
        UpdateUserRequest(username="renamed")
    assert UpdateUserRequest(team="flood").username is None


@pytest.mark.parametrize("role", ["field_officer", "operator", "user"])
def test_the_three_creatable_roles_are_accepted(role):
    assert CreateUserRequest(**{**_GOOD, "role": role}).role == role


@pytest.mark.parametrize("role", ["super_admin", "admin", "viewer", "root"])
def test_super_admin_admin_and_viewer_cannot_be_given_to_a_new_account(role):
    with pytest.raises(ValidationError):
        CreateUserRequest(**{**_GOOD, "role": role})


@pytest.mark.parametrize("name", ["O'Brien", "Smith-Jones", "Ali Jr.", "Ali_Khan", "Ali@Khan", "7"])
def test_full_names_allow_only_letters_and_spaces(name):
    with pytest.raises(ValueError, match="letters and spaces"):
        validate_full_name(name)


def test_password_confirmation_must_match_and_may_not_contain_the_username():
    with pytest.raises(ValidationError, match="do not match"):
        CreateUserRequest(**_GOOD, confirm_password="Different7Password")
    with pytest.raises(ValidationError, match="username"):
        CreateUserRequest(**{**_GOOD, "password": "Field.Ali7-Secure9"})
    with pytest.raises(ValidationError, match="do not match"):
        ChangePasswordRequest(current_password="a", new_password="Kite7Lantern2Mosaic", confirm_password="x")


@pytest.mark.parametrize("name, ok", [
    ("Muhammad Ali", "Muhammad Ali"),
    ("  Ayesha   Khan ", "Ayesha Khan"),
    ("محمد علی", "محمد علی"),
    ("", None),
])
def test_full_names_are_normalised(name, ok):
    assert validate_full_name(name) == ok


@pytest.mark.parametrize("name", ["<b>Ali</b>", "Ali123", "Ali\u0000", "a" * 101, "=cmd()"])
def test_markup_digits_and_control_characters_are_refused_in_names(name):
    with pytest.raises(ValueError):
        validate_full_name(name)


# --- login input ------------------------------------------------------------------------


@pytest.mark.parametrize("form", [
    {"username": "", "password": "x"},
    {"username": "   ", "password": "x"},
    {"username": "chand", "password": ""},
    {"username": "u" * 300, "password": "x"},
    {"username": "chand", "password": "p" * 200},
])
def test_malformed_logins_are_refused_before_any_lookup(form):
    response = TestClient(app).post("/api/v1/auth/token", data=form)
    assert response.status_code == 422
