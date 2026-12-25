# packages/backend/app/services/report_workflow.py
"""The chain of command a field report moves through.

    field officer submits         -> pending_operator
    operator starts review        -> in_review
    operator escalates            -> escalated_to_admin
    operator resolves internally  -> resolved            (false alarm / minor)
    admin confirms                -> confirmed           (raises the public alert)
    admin rejects                 -> rejected
    admin returns to operator     -> pending_operator    (needs more information)

Separation of duties is the point of the workflow, so the two halves are held
by different roles: only an operator triages, only an administrator (admin or
super_admin) makes the final decision. An administrator therefore cannot
escalate a report to themselves and then confirm it.

`resolved` is not in the original five-state list, but "Resolve internally"
needs a terminal state of its own: it is neither an administrator's
confirmation nor an administrator's rejection, and recording it as either
would misstate who decided.

Reports submitted before this workflow carry the old upper-case states;
migration 0025 rewrites them, and `normalise` maps any that remain.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Optional

PENDING_OPERATOR = "pending_operator"
IN_REVIEW = "in_review"
ESCALATED = "escalated_to_admin"
CONFIRMED = "confirmed"
REJECTED = "rejected"
RESOLVED = "resolved"

STATES = (PENDING_OPERATOR, IN_REVIEW, ESCALATED, CONFIRMED, REJECTED, RESOLVED)
TERMINAL = frozenset({CONFIRMED, REJECTED, RESOLVED})

#: Pre-workflow states -> their place in this one (also used by migration 0025).
LEGACY = {
    "PENDING": PENDING_OPERATOR,
    "NEEDS_INVESTIGATION": IN_REVIEW,
    "CONFIRMED": CONFIRMED,
    "REJECTED": REJECTED,
}

OPERATOR = "operator"
ADMIN_ROLES = frozenset({"admin", "super_admin"})

#: Report severities that notify operators the moment they are submitted.
ALERTING_SEVERITIES = frozenset({"high", "critical"})


@dataclass(frozen=True)
class Action:
    name: str
    label: str
    sources: frozenset[str]
    target: str
    #: "operator" or "admin": who may take it.
    tier: str
    note_required: bool


ACTIONS: dict[str, Action] = {
    a.name: a
    for a in (
        Action("start_review", "Start review", frozenset({PENDING_OPERATOR}), IN_REVIEW, OPERATOR, False),
        Action("escalate", "Escalate to Admin", frozenset({IN_REVIEW}), ESCALATED, OPERATOR, True),
        Action("resolve", "Resolve Internally", frozenset({IN_REVIEW}), RESOLVED, OPERATOR, True),
        Action("confirm", "Confirm", frozenset({ESCALATED}), CONFIRMED, "admin", False),
        Action("reject", "Reject", frozenset({ESCALATED}), REJECTED, "admin", True),
        Action("return", "Return to Operator", frozenset({ESCALATED}), PENDING_OPERATOR, "admin", True),
    )
}


def normalise(status: Optional[str]) -> str:
    """The workflow state for a stored value, mapping pre-workflow states."""
    if status in STATES:
        return status  # type: ignore[return-value]
    return LEGACY.get(status or "", PENDING_OPERATOR)


def role_holds(role: Optional[str], tier: str) -> bool:
    if tier == OPERATOR:
        return role == OPERATOR
    return role in ADMIN_ROLES


def available_actions(status: Optional[str], role: Optional[str]) -> list[str]:
    """Actions this role may take on a report in this state, in display order."""
    state = normalise(status)
    return [a.name for a in ACTIONS.values() if state in a.sources and role_holds(role, a.tier)]


class TransitionError(ValueError):
    """An illegal move. `status_code` is the HTTP answer: 403 or 409/422."""

    def __init__(self, message: str, status_code: int):
        super().__init__(message)
        self.status_code = status_code


def plan(status: Optional[str], role: Optional[str], action_name: str, note: Optional[str]) -> Action:
    """Validate one move and return it, or raise TransitionError."""
    action = ACTIONS.get(action_name)
    if action is None:
        raise TransitionError(f"unknown action {action_name!r}; one of {list(ACTIONS)}", 422)
    if not role_holds(role, action.tier):
        who = "an operator" if action.tier == OPERATOR else "an administrator"
        raise TransitionError(f"'{action.label}' is taken by {who}", 403)
    state = normalise(status)
    if state not in action.sources:
        raise TransitionError(
            f"cannot '{action.label}' a report that is {state}; "
            f"it applies to: {', '.join(sorted(action.sources))}",
            409,
        )
    if action.note_required and not (note or "").strip():
        raise TransitionError(f"'{action.label}' needs a note explaining the decision", 422)
    return action


#: Deciding many reports at once: what "approve" and "reject" mean for each
#: role. The chain of command still holds: an operator's approval sends the
#: report to an administrator, it does not confirm it.
BULK_ACTIONS: dict[str, dict[str, str]] = {
    OPERATOR: {"approve": "escalate", "reject": "resolve"},
    "admin": {"approve": "confirm", "reject": "reject"},
}


def bulk_steps(status: Optional[str], role: Optional[str], decision: str) -> list[str]:
    """The actions that carry out a bulk decision on one report. An operator's
    decision on an untouched report starts the review on the way."""
    final = BULK_ACTIONS[OPERATOR if role == OPERATOR else "admin"][decision]
    if role == OPERATOR and normalise(status) == PENDING_OPERATOR:
        return ["start_review", final]
    return [final]


def is_alerting(severity: Optional[str]) -> bool:
    return (severity or "").strip().lower() in ALERTING_SEVERITIES
