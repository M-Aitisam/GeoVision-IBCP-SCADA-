# packages/backend/app/core/email_policy.py
"""Strict email address rules, beyond what EmailStr checks.

EmailStr proves an address is well formed by RFC 5322, which is far looser
than any address a person actually uses: it accepts quoted local parts,
"!#$&*" characters, one-letter domains and made-up top-level domains. These
rules accept the addresses real mail providers issue and refuse the rest.

Mirrored in packages/dashboard/src/lib/emailPolicy.ts. The two must agree, or
the form would accept what the API refuses.

What is checked:
  * local part: letters, digits and . _ % + - ; starts and ends with a letter,
    digit or underscore; no two dots in a row; at most 64 characters.
  * domain: at least two labels; each label letters, digits and internal
    hyphens; the top-level domain must be a real one (KNOWN_TLDS).
  * the registrable name (the label before the public suffix) must be at
    least 3 characters, or 2 under a country second-level suffix such as
    edu.pk or co.uk. That is the rule that refuses "gc.com" and "g.com".

The registrable-name rule is a deliberate trade: it also refuses a genuine
address at a two-letter domain such as hp.com. This platform provisions
accounts for known government, university and staff users, and a typo'd
domain is far more common among them than a two-letter employer.
"""
from __future__ import annotations

import re

# Generic top-level domains that real mail is sent from. Not every gTLD that
# exists — only ones an account holder here could plausibly use.
GENERIC_TLDS = frozenset(
    """
    com org net edu gov mil int info biz name pro aero coop museum mobi asia
    jobs tel travel cat app dev io ai cloud online site tech store xyz live
    news email global agency digital company world today life network systems
    services solutions group center academy institute university school
    education foundation africa health media studio software consulting
    """.split()
)

# ISO 3166 country-code top-level domains (plus eu and the uk/ac/su legacy
# codes that are in active use).
COUNTRY_TLDS = frozenset(
    """
    ac ad ae af ag ai al am ao aq ar as at au aw ax az ba bb bd be bf bg bh bi
    bj bm bn bo bq br bs bt bw by bz ca cc cd cf cg ch ci ck cl cm cn co cr cu
    cv cw cx cy cz de dj dk dm do dz ec ee eg er es et eu fi fj fk fm fo fr ga
    gb gd ge gf gg gh gi gl gm gn gp gq gr gs gt gu gw gy hk hm hn hr ht hu id
    ie il im in io iq ir is it je jm jo jp ke kg kh ki km kn kp kr kw ky kz la
    lb lc li lk lr ls lt lu lv ly ma mc md me mf mg mh mk ml mm mn mo mp mq mr
    ms mt mu mv mw mx my mz na nc ne nf ng ni nl no np nr nu nz om pa pe pf pg
    ph pk pl pm pn pr ps pt pw py qa re ro rs ru rw sa sb sc sd se sg sh si sk
    sl sm sn so sr ss st su sv sx sy sz tc td tf tg th tj tk tl tm tn to tr tt
    tv tw tz ua ug uk us uy uz va vc ve vg vi vn vu wf ws ye yt za zm zw
    """.split()
)

KNOWN_TLDS = GENERIC_TLDS | COUNTRY_TLDS

# Second-level suffixes under a country code: in "uni.edu.pk" the registrable
# name is "uni", not "edu".
COUNTRY_SECOND_LEVEL = frozenset(
    "com org net edu gov ac co mil gob gouv go or ne nic res web biz info".split()
)

MIN_NAME = 3
MIN_NAME_UNDER_SECOND_LEVEL = 2
LOCAL_MAX = 64

_LOCAL = re.compile(r"^[A-Za-z0-9_](?:[A-Za-z0-9._%+-]*[A-Za-z0-9_])?$")
_LABEL = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$")


def check_email(email: str) -> str:
    """Return the address if it passes every rule; raise ValueError otherwise.

    The messages are shown to the user verbatim.
    """
    local, at, domain = email.rpartition("@")
    if not at or not local or not domain:
        raise ValueError("enter a valid email address (for example: name@org.pk)")

    if len(local) > LOCAL_MAX or ".." in local or not _LOCAL.match(local):
        raise ValueError(
            "the part before @ may contain only letters, digits and . _ % + - "
            "and must start and end with a letter or digit"
        )

    domain = domain.strip().lower()
    labels = domain.split(".")
    if len(labels) < 2:
        raise ValueError("email domain must include a dot (for example: name@org.pk)")
    if not all(_LABEL.match(label) for label in labels):
        raise ValueError("email domain contains an invalid part")

    tld = labels[-1]
    if tld not in KNOWN_TLDS:
        raise ValueError(
            f"'.{tld}' is not a recognised top-level domain (for example: .com, .pk, .org)"
        )

    under_second_level = (
        tld in COUNTRY_TLDS and len(labels) >= 3 and labels[-2] in COUNTRY_SECOND_LEVEL
    )
    name = labels[-3] if under_second_level else labels[-2]
    minimum = MIN_NAME_UNDER_SECOND_LEVEL if under_second_level else MIN_NAME
    if len(name) < minimum:
        raise ValueError(
            f"'{domain}' does not look like a real mail domain — "
            "check for a typo (for example: gmail.com, not gc.com)"
        )
    suggestion = provider_typo(domain)
    if suggestion:
        raise ValueError(
            f"'{domain}' looks like a misspelling of {suggestion} — "
            f"did you mean {email[: email.rfind('@')]}@{suggestion}?"
        )
    return email


# --- Misspelled mail providers ----------------------------------------------
#
# 'hasnat@gmai.com' passes every rule above: it is a well-formed address on a
# real-looking domain. It is still almost certainly a typo, and an account
# created with it can never receive mail or sign in with Google. So a domain
# one or two keystrokes away from a big provider is refused with the
# correction, unless it is itself a real mail domain.

# The providers mistyped often enough to check. Short ones (aol.com, msn.com,
# me.com) are left out on purpose: within one edit of them are many real
# company domains.
PROVIDERS = (
    "gmail.com", "googlemail.com", "yahoo.com", "hotmail.com", "outlook.com",
    "icloud.com", "protonmail.com",
)
# Real domains that sit within an edit of a provider and must not be refused.
REAL_NEAR_PROVIDERS = frozenset({
    "mail.com", "email.com", "cloud.com", "ymail.com", "live.com", "gmx.com",
    "proton.me", "outlook.pk", "hotmail.co.uk", "yahoo.co.uk", "yahoo.co.in",
})
# Provider names checked whatever the suffix (gmai.pk, gmial.com.pk).
PROVIDER_NAMES = ("gmail", "hotmail", "yahoo", "outlook")
# Real names one edit from a provider name.
REAL_NEAR_NAMES = frozenset({"mail", "email", "ymail"})


def _edit_distance(a: str, b: str) -> int:
    """Optimal string alignment distance: insert, delete, substitute, swap."""
    prev2: list = []
    prev = list(range(len(b) + 1))
    for i in range(1, len(a) + 1):
        cur = [i] + [0] * len(b)
        for j in range(1, len(b) + 1):
            cost = 0 if a[i - 1] == b[j - 1] else 1
            cur[j] = min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
            if i > 1 and j > 1 and a[i - 1] == b[j - 2] and a[i - 2] == b[j - 1]:
                cur[j] = min(cur[j], prev2[j - 2] + 1)
        prev2, prev = prev, cur
    return prev[len(b)]


def provider_typo(domain: str) -> "str | None":
    """The provider domain `domain` looks like a misspelling of, or None."""
    domain = domain.lower()
    if domain in PROVIDERS or domain in REAL_NEAR_PROVIDERS:
        return None
    for provider in PROVIDERS:
        allowed = 1 if len(provider) <= 10 else 2
        if _edit_distance(domain, provider) <= allowed:
            return provider
    name = domain.split(".")[0]
    if name in REAL_NEAR_NAMES:
        return None
    # Gmail has exactly one address domain: gmail.pk or gmail.co is a typo.
    if name == "gmail":
        return "gmail.com"
    for provider_name in PROVIDER_NAMES:
        if name != provider_name and _edit_distance(name, provider_name) == 1:
            return f"{provider_name}.com"
    return None
