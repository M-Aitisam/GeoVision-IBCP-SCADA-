# packages/backend/app/services/ml/retrain_control.py
"""Triggering the ML retraining workflow from the API.

Same shape and reasoning as app.services.ingestion_control: the API never
trains in-process (Vercel's execution budget is seconds; a hyperparameter
search over a real dataset is minutes), so this only dispatches the
`ml-training.yml` GitHub Actions workflow and reports whether that dispatch
was accepted.
"""
from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import Any, Optional

import httpx

from app.core.config import settings

logger = logging.getLogger(__name__)

GITHUB_API = "https://api.github.com"
DISPATCH_TIMEOUT_SECONDS = 15.0


class RetrainControlError(RuntimeError):
    """Dispatch failed for a reason worth showing the caller (maps to 502)."""


@dataclass
class RetrainDispatchResult:
    accepted: bool
    detail: str
    workflow: Optional[str] = None
    repository: Optional[str] = None
    cli_command: Optional[str] = None

    def to_json(self) -> dict[str, Any]:
        return {
            "accepted": self.accepted,
            "detail": self.detail,
            "workflow": self.workflow,
            "repository": self.repository,
            "cli_command": self.cli_command,
        }


def dispatch_configured() -> bool:
    return bool(settings.GITHUB_REPOSITORY and settings.GITHUB_DISPATCH_TOKEN)


# The same pipeline the workflow runs: trains the served CatBoost model's
# successor and replaces it only if it is at least as good on a newer holdout.
CLI_COMMAND = (
    "cd packages/ml-pipeline && "
    "python -m training.retrain --input <gee_satellite_observations.csv.gz> --promote --record-db"
)


async def dispatch_retrain() -> RetrainDispatchResult:
    if not dispatch_configured():
        return RetrainDispatchResult(
            accepted=False,
            detail=(
                "Remote retraining dispatch is not configured on this deployment "
                "(GITHUB_REPOSITORY and GITHUB_DISPATCH_TOKEN are unset). Run the "
                "pipeline manually with the command below."
            ),
            cli_command=CLI_COMMAND,
        )

    url = (
        f"{GITHUB_API}/repos/{settings.GITHUB_REPOSITORY}"
        f"/actions/workflows/{settings.ML_TRAINING_WORKFLOW_FILE}/dispatches"
    )
    payload = {"ref": settings.GITHUB_WORKFLOW_REF, "inputs": {}}

    try:
        async with httpx.AsyncClient(timeout=DISPATCH_TIMEOUT_SECONDS) as client:
            response = await client.post(
                url,
                json=payload,
                headers={
                    "Accept": "application/vnd.github+json",
                    "Authorization": f"Bearer {settings.GITHUB_DISPATCH_TOKEN}",
                    "X-GitHub-Api-Version": "2022-11-28",
                },
            )
    except httpx.HTTPError as exc:
        logger.error("ml retrain dispatch transport failure: %s", type(exc).__name__)
        raise RetrainControlError(
            f"could not reach GitHub to dispatch the workflow ({type(exc).__name__})"
        ) from None

    if response.status_code == 204:
        logger.info("dispatched ml-training workflow")
        return RetrainDispatchResult(
            accepted=True,
            detail=(
                "Retraining workflow dispatched. The candidate replaces the served model only "
                "if it scores at least as well on the newest holdout; the run summary in GitHub "
                "Actions states the decision."
            ),
            workflow=settings.ML_TRAINING_WORKFLOW_FILE,
            repository=settings.GITHUB_REPOSITORY,
            cli_command=CLI_COMMAND,
        )

    if response.status_code in (401, 403):
        detail = "GitHub rejected the dispatch token (needs `actions: write` on this repo)"
    elif response.status_code == 404:
        detail = (
            f"workflow {settings.ML_TRAINING_WORKFLOW_FILE!r} or repository "
            f"{settings.GITHUB_REPOSITORY!r} not found"
        )
    else:
        detail = f"GitHub returned {response.status_code}"

    logger.error("ml retrain dispatch failed: %s", detail)
    raise RetrainControlError(detail)


# ---------------------------------------------------------------------------
# Training run history — read back from the same workflow the dispatch starts.
# ---------------------------------------------------------------------------

# GitHub's run state → the training states the admin UI shows. A run that is
# still going is "TRAINING": the workflow does not report finer progress, and
# none is invented here.
def training_state(status: Optional[str], conclusion: Optional[str]) -> str:
    if status in ("queued", "waiting", "requested", "pending"):
        return "QUEUED"
    if status == "in_progress":
        return "TRAINING"
    if status == "completed":
        return "COMPLETED" if conclusion == "success" else "FAILED"
    return "UNKNOWN"


async def list_training_runs(limit: int = 15) -> list[dict[str, Any]]:
    """Recent runs of the ML training workflow, newest first.

    Raises RetrainControlError when GitHub cannot be reached or refuses; the
    caller reports that rather than an empty (and so misleading) history.
    """
    url = (
        f"{GITHUB_API}/repos/{settings.GITHUB_REPOSITORY}"
        f"/actions/workflows/{settings.ML_TRAINING_WORKFLOW_FILE}/runs"
    )
    try:
        async with httpx.AsyncClient(timeout=DISPATCH_TIMEOUT_SECONDS) as client:
            response = await client.get(
                url,
                params={"per_page": limit},
                headers={
                    "Accept": "application/vnd.github+json",
                    "Authorization": f"Bearer {settings.GITHUB_DISPATCH_TOKEN}",
                    "X-GitHub-Api-Version": "2022-11-28",
                },
            )
    except httpx.HTTPError as exc:
        raise RetrainControlError(
            f"could not reach GitHub to read training runs ({type(exc).__name__})"
        ) from None
    if response.status_code != 200:
        raise RetrainControlError(f"GitHub returned {response.status_code} for the training run history")

    runs = []
    for r in response.json().get("workflow_runs", []):
        runs.append(
            {
                "run_id": r.get("id"),
                "run_number": r.get("run_number"),
                "state": training_state(r.get("status"), r.get("conclusion")),
                "github_status": r.get("status"),
                "conclusion": r.get("conclusion"),
                "trigger": r.get("event"),
                "created_at": r.get("created_at"),
                "started_at": r.get("run_started_at"),
                "updated_at": r.get("updated_at"),
                "commit": (r.get("head_sha") or "")[:7] or None,
                "url": r.get("html_url"),
            }
        )
    return runs
