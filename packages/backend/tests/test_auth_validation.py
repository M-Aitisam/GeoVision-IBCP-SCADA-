# packages/backend/tests/test_auth_validation.py
"""The throttle, and the two input rules added after the live demo.

conftest.py turns the limiter off for the rest of the suite (the other tests
drive /auth/token dozens of times a second and would spend their time
collecting 429s). The throttle test here builds its own limiter rather than
re-enabling the shared one, so it cannot leak a consumed quota into whatever
runs next.
"""
from __future__ import annotations

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from slowapi import Limiter, _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded

from app.api.v1.endpoints.auth import (
    validate_email_domain,
    validate_password_strength,
)
from app.core.deps import rate_limit_key


# --- email plausibility -----------------------------------------------------
#
# EmailStr only proves an address is well formed. "abc@g.com" is well formed,
# and g.com is a real registered domain, so no syntax check will ever reject
# it — which is exactly what was typed during the demo. These rules are a
# deliberate plausibility heuristic layered on top.


@pytest.mark.parametrize(
    "address",
    [
        "ali@gmail.com",
        "ali@yahoo.com",
        "student@uni.edu.pk",
        "officer@ndma.gov.pk",
        "a.b-c@sub.domain.co.uk",
        "first.last+tag@outlook.com",
        "ali_99@hotmail.co.uk",
        "registrar@nu.edu.pk",  # two-letter name is fine under edu.pk
        "info@nust.pk",
        "team@geovision.org",
        "dev@startup.io",
    ],
)
def test_real_looking_addresses_are_accepted(address):
    assert validate_email_domain(address) == address


@pytest.mark.parametrize(
    "address",
    [
        "abc@g.com",  # the one from the demo: one-character domain label
        "x@a.com",
        "someone@test",  # no dot at all
        "someone@thing.test",  # RFC 2606 reserved
        "someone@thing.invalid",
        "someone@thing.localhost",
        "someone@thing.c",  # single-character TLD
        "someone@thing.123",  # numeric TLD
        "someone@-bad.com",  # label cannot start with a hyphen
        # Strict rules added after gc.com was accepted:
        "someone@gc.com",  # two-letter registrable name
        "someone@ab.org",
        "someone@site.fake",  # not a real top-level domain
        "someone@site.comm",
        "someone@site.abcxyz",
        "someone@x.edu.pk",  # one letter under a country second-level suffix
        ".ali@gmail.com",  # local part starts with a dot
        "ali.@gmail.com",  # ... or ends with one
        "ali..khan@gmail.com",  # two dots in a row
        "ali khan@gmail.com",  # space
        "ali!#@gmail.com",  # characters no provider issues
        "@gmail.com",
        "ali@",
    ],
)
def test_implausible_domains_are_rejected(address):
    with pytest.raises(ValueError):
        validate_email_domain(address)


def test_the_rejection_message_names_the_domain():
    """The message is shown to the user verbatim, so it has to be actionable."""
    with pytest.raises(ValueError, match="g.com"):
        validate_email_domain("abc@g.com")


# --- misspelled mail providers ----------------------------------------------
# hasnatofficer1@gmai.com was accepted and created: well formed, but a typo.


@pytest.mark.parametrize(
    "address,suggestion",
    [
        ("hasnatofficer1@gmai.com", "gmail.com"),
        ("a@gmial.com", "gmail.com"),
        ("a@gamil.com", "gmail.com"),
        ("a@gmal.com", "gmail.com"),
        ("a@gmaill.com", "gmail.com"),
        ("a@gnail.com", "gmail.com"),
        ("a@gmail.co", "gmail.com"),
        ("a@gmail.cm", "gmail.com"),
        ("a@gmail.pk", "gmail.com"),
        ("a@gmai.com.pk", "gmail.com"),
        ("a@hotmial.com", "hotmail.com"),
        ("a@hotmal.com", "hotmail.com"),
        ("a@yaho.com", "yahoo.com"),
        ("a@yahooo.com", "yahoo.com"),
        ("a@outlok.com", "outlook.com"),
        ("a@iclod.com", "icloud.com"),
    ],
)
def test_misspelled_providers_are_refused_with_the_correction(address, suggestion):
    with pytest.raises(ValueError, match=f"did you mean .*@{suggestion}"):
        validate_email_domain(address)


@pytest.mark.parametrize(
    "address",
    ["a@gmail.com", "a@googlemail.com", "a@mail.com", "a@email.com", "a@ymail.com",
     "a@live.com", "a@hotmail.co.uk", "a@yahoo.co.uk", "a@nespak.com.pk", "a@pu.edu.pk"],
)
def test_real_domains_near_a_provider_are_still_accepted(address):
    assert validate_email_domain(address) == address


def test_an_admin_cannot_create_an_account_on_a_misspelled_provider():
    from app.api.v1.endpoints.auth import CreateUserRequest

    with pytest.raises(ValueError, match="gmail.com"):
        CreateUserRequest(
            username="HasnatOfficer1", email="hasnatofficer1@gmai.com",
            password="River-Gauge-Night7", role="field_officer", region_id="40329",
        )


# --- password strength ------------------------------------------------------


@pytest.mark.parametrize("password", ["Correct Horse Battery 9", "Kite7Lantern2Mosaic", "rIver-bend-42Q"])
def test_mixed_case_and_digits_is_accepted(password):
    assert validate_password_strength(password) == password


@pytest.mark.parametrize(
    "password",
    [
        "password",  # letters only
        "12345678",  # digits only
        "PASSWORD1",  # no lower case
        "password1",  # no upper case
        "PasswordOnly",  # no digit
        "Abc12345",  # strong mix but shorter than 12
        "Password2024!",  # common base word with rule-satisfying suffix
        "Qwerty123456",  # keyboard walk
        "Aaaaaaaaaaa1",  # too few distinct characters
        " Leading9Space",  # surrounding whitespace
    ],
)
def test_single_class_passwords_are_rejected(password):
    with pytest.raises(ValueError):
        validate_password_strength(password)


# --- throttle ---------------------------------------------------------------


def _throttled_app(limit: str) -> TestClient:
    app = FastAPI()
    limiter = Limiter(key_func=rate_limit_key)
    app.state.limiter = limiter
    app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)

    @app.post("/token")
    @limiter.limit(limit)
    async def token(request: Request):  # noqa: ARG001 - required by slowapi
        return {"ok": True}

    return TestClient(app)


def test_the_eleventh_attempt_in_a_minute_is_refused():
    client = _throttled_app("10/minute")
    codes = [client.post("/token").status_code for _ in range(11)]
    assert codes[:10] == [200] * 10
    assert codes[10] == 429


def test_callers_are_throttled_separately():
    """Behind Vercel the socket peer is the proxy.

    slowapi's default get_remote_address would therefore put every user in the
    world in one bucket, so the first ten sign-ins anywhere would lock out
    everyone else. rate_limit_key reads the forwarded header instead.
    """
    client = _throttled_app("2/minute")
    for _ in range(2):
        assert client.post("/token", headers={"x-real-ip": "1.1.1.1"}).status_code == 200
    assert client.post("/token", headers={"x-real-ip": "1.1.1.1"}).status_code == 429
    # A different caller still has their full quota.
    assert client.post("/token", headers={"x-real-ip": "2.2.2.2"}).status_code == 200


def test_the_forwarded_header_is_preferred_over_the_socket_peer():
    request = type(
        "R",
        (),
        {"headers": {"x-forwarded-for": "9.9.9.9, 10.0.0.1"}, "client": None},
    )()
    # The left-most entry is the original caller; the rest are proxies.
    assert rate_limit_key(request) == "9.9.9.9"


def test_a_password_built_on_the_username_is_rejected():
    with pytest.raises(ValueError, match="username"):
        validate_password_strength("Hasnat-Field-2026x", "hasnat")
