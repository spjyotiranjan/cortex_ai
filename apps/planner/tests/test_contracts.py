import json
from pathlib import Path

import pytest
from pydantic import ValidationError

from apps.planner.contracts import ErrorContract, ExecutionPlan, PlatformArtifact, StepResult

FIXTURES_DIR = Path(__file__).resolve().parents[3] / "packages" / "shared" / "fixtures"


def fixture(name: str) -> dict:
    return json.loads((FIXTURES_DIR / name).read_text(encoding="utf-8"))


def test_valid_flagship_plan_fixture_matches_pydantic_contract() -> None:
    plan = ExecutionPlan.model_validate(fixture("valid-flagship-plan.json"))

    assert plan.version == "1.0"
    assert [step.id for step in plan.steps] == [
        "fetch_github_context",
        "generate_summary",
        "publish_linkedin_post",
        "upsert_google_sheet_row",
    ]


def test_invalid_missing_dependency_plan_is_rejected() -> None:
    with pytest.raises(ValidationError):
        ExecutionPlan.model_validate(fixture("invalid-missing-dependency-plan.json"))


def test_worker_and_integration_fixtures_match_pydantic_contracts() -> None:
    ErrorContract.model_validate(fixture("linkedin-retryable-failure.json"))
    StepResult.model_validate(fixture("google-upsert-output.json"))
    PlatformArtifact.model_validate(fixture("github-commit-artifact.json"))
