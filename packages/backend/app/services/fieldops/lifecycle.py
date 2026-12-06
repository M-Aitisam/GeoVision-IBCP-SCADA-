"""Inspection lifecycle: statuses, who may move a task where.

The database enforces the same transition table (gv_inspection_transition_allowed,
migration 0025); tests/test_fieldops.py checks the two copies agree, so this
module can answer "may I?" before a round trip without becoming a second
authority that could drift.
"""
from __future__ import annotations

STATUSES = (
    "created",           # exists, no officer yet (AI task in a district with no officer)
    "pending_approval",  # AI candidate or officer discovery waiting for an administrator
    "assigned",
    "accepted",
    "in_progress",
    "submitted",
    "under_review",
    "verified",
    "rejected",
    "cancelled",
)

STATUS_LABEL = {
    "created": "Detected / created",
    "pending_approval": "Pending approval",
    "assigned": "Assigned",
    "accepted": "Accepted",
    "in_progress": "In progress",
    "submitted": "Submitted",
    "under_review": "Under review",
    "verified": "Verified",
    "rejected": "Rejected",
    "cancelled": "Cancelled",
}

TRANSITIONS: dict[str, tuple[str, ...]] = {
    "created": ("pending_approval", "assigned", "cancelled"),
    "pending_approval": ("assigned", "rejected", "cancelled"),
    # assigned -> assigned is a reassignment to another officer.
    "assigned": ("accepted", "assigned", "cancelled"),
    "accepted": ("in_progress", "assigned", "cancelled"),
    "in_progress": ("submitted", "assigned", "cancelled"),
    # submitted/under_review -> in_progress returns the task for more evidence.
    "submitted": ("under_review", "verified", "rejected", "in_progress"),
    "under_review": ("verified", "rejected", "in_progress"),
    "verified": (),
    "rejected": (),
    "cancelled": (),
}

TERMINAL = frozenset(s for s, targets in TRANSITIONS.items() if not targets)
OPEN = tuple(s for s in STATUSES if s not in TERMINAL)
#: Statuses in which an officer is working the task.
ACTIVE = ("assigned", "accepted", "in_progress")
#: Statuses the assigned officer sees. A pending proposal is visible only to
#: the officer who made it (checked separately).
OFFICER_VISIBLE = ("assigned", "accepted", "in_progress", "submitted", "under_review", "verified", "rejected", "cancelled")
REASSIGNABLE = ("assigned", "accepted", "in_progress")
CANCELLABLE = tuple(s for s in STATUSES if "cancelled" in TRANSITIONS[s])

#: The only moves a field officer may make, and from where.
OFFICER_ACTIONS: dict[str, tuple[str, str]] = {
    "accept": ("assigned", "accepted"),
    "start": ("accepted", "in_progress"),
    # submit is done by filing a report (POST .../reports), never bare.
}

#: Administrator review actions on submitted work.
REVIEW_ACTIONS: dict[str, str] = {
    "start_review": "under_review",
    "verify": "verified",
    "reject": "rejected",
    "return": "in_progress",
}


def can_transition(old: str | None, new: str) -> bool:
    if old is None:
        return new in STATUSES
    if old == new:
        return True
    return new in TRANSITIONS.get(old, ())


class TransitionError(ValueError):
    pass


def require_transition(old: str, new: str) -> None:
    if not can_transition(old, new):
        raise TransitionError(
            f"an inspection that is {STATUS_LABEL.get(old, old).lower()} cannot become "
            f"{STATUS_LABEL.get(new, new).lower()}"
        )
