from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, HttpUrl, model_validator

SagaRunStatus = Literal[
    "PENDING",
    "PLANNING",
    "PLAN_FAILED",
    "READY",
    "RUNNING",
    "PARTIALLY_COMPLETE_RETRYING",
    "WAITING_FOR_USER",
    "COMPLETED",
    "FAILED",
    "CANCELLED",
]

SagaStepStatus = Literal[
    "PENDING",
    "QUEUED",
    "RUNNING",
    "RETRY_SCHEDULED",
    "WAITING_FOR_AUTH",
    "WAITING_FOR_USER",
    "COMPLETED",
    "FAILED",
    "SKIPPED",
]

Platform = Literal["github", "linkedin", "google", "system"]
FailureMode = Literal["retryable", "auth_required", "validation_failed", "terminal"]
BackoffStrategy = Literal["fixed", "exponential"]


class ContractModel(BaseModel):
    model_config = ConfigDict(extra="ignore")


class RetryPolicy(ContractModel):
    maxAttempts: int = Field(gt=0)
    backoff: BackoffStrategy
    baseDelayMs: int = Field(ge=0)


class ExecutionStep(ContractModel):
    id: str = Field(min_length=1)
    platform: Platform
    action: str = Field(min_length=1)
    dependsOn: list[str]
    input: dict[str, Any]
    retryPolicy: RetryPolicy
    idempotencyKey: str = Field(min_length=1)


class ExecutionPlan(ContractModel):
    version: str = Field(min_length=1)
    summary: str = Field(min_length=1)
    steps: list[ExecutionStep] = Field(min_length=1)

    @model_validator(mode="after")
    def validate_dependencies(self) -> "ExecutionPlan":
        step_ids = {step.id for step in self.steps}
        if len(step_ids) != len(self.steps):
            raise ValueError("Execution plan contains duplicate step ids")

        for step in self.steps:
            for dependency in step.dependsOn:
                if dependency not in step_ids:
                    raise ValueError(f"Step {step.id} depends on unknown step {dependency}")

        return self


class UserCommand(ContractModel):
    userId: str = Field(min_length=1)
    command: str = Field(min_length=1)
    context: dict[str, Any] = Field(default_factory=dict)


class SagaRun(ContractModel):
    id: str = Field(min_length=1)
    userId: str = Field(min_length=1)
    command: str = Field(min_length=1)
    status: SagaRunStatus
    plan: ExecutionPlan | None
    createdAt: str
    completedAt: str | None


class SagaStep(ContractModel):
    id: str = Field(min_length=1)
    runId: str = Field(min_length=1)
    platform: Platform
    action: str = Field(min_length=1)
    status: SagaStepStatus
    attempts: int = Field(ge=0)
    idempotencyKey: str = Field(min_length=1)
    input: dict[str, Any]
    output: dict[str, Any] | None
    error: dict[str, Any] | None
    nextRetryAt: str | None


class PlatformArtifact(ContractModel):
    runId: str = Field(min_length=1)
    platform: Platform
    artifactType: str = Field(min_length=1)
    externalId: str = Field(min_length=1)
    url: HttpUrl | None
    payload: dict[str, Any] = Field(default_factory=dict)


class StepResult(ContractModel):
    stepId: str = Field(min_length=1)
    status: SagaStepStatus
    output: dict[str, Any] = Field(default_factory=dict)


class ErrorContract(ContractModel):
    code: str = Field(min_length=1)
    failureMode: FailureMode
    message: str = Field(min_length=1)
    retryAfterMs: int | None = Field(default=None, ge=0)
    raw: dict[str, Any] = Field(default_factory=dict)
