"""One password policy for every place a password is chosen.

Registration, administrator-created accounts and password changes all call
`check_password`, so the rule cannot drift between them. Signing in does NOT:
an account whose password predates this policy must still be able to sign in
(and is then free to change it).

The policy:
  * at least MIN_LENGTH (12) characters, at most 128 and 72 UTF-8 bytes (bcrypt);
  * lower case, upper case and a digit (a symbol is welcome, not required:
    forcing one pushes people to 'Password1!' patterns);
  * not a commonly breached password, judged after stripping the trailing
    digits and symbols people add to satisfy rules ('Password2024!' counts);
  * not built around the account's own username;
  * no leading/trailing whitespace or control characters.

Only the hash is ever stored (bcrypt, app.core.security).
"""
from __future__ import annotations

import re
import string
import unicodedata
from typing import Optional

MIN_LENGTH = 12
MAX_LENGTH = 128
BCRYPT_MAX_BYTES = 72

# The base words behind the most common breached passwords (NCSC / HIBP top
# lists), plus local ones. Compared after lower-casing and stripping trailing
# digits/symbols, so each entry covers its numbered and punctuated variants.
_COMMON_BASES = frozenset({
    "password", "passw0rd", "p@ssword", "p@ssw0rd", "qwerty", "qwertyuiop", "asdfgh",
    "asdfghjkl", "zxcvbn", "zxcvbnm", "letmein", "welcome", "admin", "administrator",
    "iloveyou", "monkey", "dragon", "football", "baseball", "cricket", "master",
    "sunshine", "princess", "shadow", "superman", "batman", "trustno", "freedom",
    "whatever", "starwars", "login", "abc", "abcdef", "abcdefgh", "changeme",
    "default", "secret", "geovision", "scada", "pakistan", "lahore", "karachi",
    "islamabad", "user", "test", "guest", "root", "hello", "computer", "internet",
    "qazwsx", "1q2w3e", "1qaz2wsx", "q1w2e3r4", "aa", "aaaaaa", "summer", "winter",
    "spring", "autumn", "january", "december", "pass", "mypassword", "newpassword",
})
_COMMON_FULL = frozenset({
    "123456789012", "1234567890ab", "qwerty123456", "password1234", "password12345",
    "aaaaaaaaaaaa", "111111111111", "000000000000", "123123123123", "abcabcabcabc",
})
_TRAILING_NOISE = re.compile(r"[\d\W_]+$")
_LEADING_NOISE = re.compile(r"^[\d\W_]+")


def _base(password: str) -> str:
    lowered = password.lower()
    return _LEADING_NOISE.sub("", _TRAILING_NOISE.sub("", lowered))


def is_common(password: str) -> bool:
    lowered = password.lower()
    if lowered in _COMMON_FULL:
        return True
    if len(set(lowered)) <= 3:  # 'aaaaaaaaaaa1A', 'abababababab'
        return True
    base = _base(password)
    return base in _COMMON_BASES or (base == "" and password.isdigit())


def check_password(password: Optional[str], username: Optional[str] = None) -> str:
    """Return the password, or raise ValueError with a message for the user."""
    if password is None or password == "":
        raise ValueError("password is required")
    if password != password.strip():
        raise ValueError("password must not start or end with a space")
    if any(unicodedata.category(c) == "Cc" for c in password):
        raise ValueError("password contains a control character")
    if len(password) < MIN_LENGTH:
        raise ValueError(f"password must be at least {MIN_LENGTH} characters")
    if len(password) > MAX_LENGTH or len(password.encode("utf-8")) > BCRYPT_MAX_BYTES:
        raise ValueError(
            f"password must be at most {BCRYPT_MAX_BYTES} bytes when UTF-8 encoded "
            "(non-ASCII characters use more than one byte)"
        )
    missing = [
        name
        for name, group in (
            ("a lower case letter", string.ascii_lowercase),
            ("an upper case letter", string.ascii_uppercase),
            ("a digit", string.digits),
        )
        if not any(c in group for c in password)
    ]
    if missing:
        raise ValueError("password must contain " + ", ".join(missing))
    if is_common(password):
        raise ValueError("this password is too common; choose something less predictable")
    if username and len(username) >= 3 and username.lower() in password.lower():
        raise ValueError("password must not contain the username")
    return password
