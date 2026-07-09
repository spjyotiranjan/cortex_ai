from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

Platform = Literal["github", "linkedin", "google", "system"]
BackoffStrategy = Literal["fixed", "exponential"]
ChatIntent = Literal["answer", "execution_plan", "clarification", "unsupported"]
PlannerAuditStatus = Literal["ok", "fallback", "validation_failed", "provider_error", "unsupported"]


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


class KnowledgeSource(ContractModel):
    type: Literal["run", "artifact", "memory", "platform_snapshot", "connection", "planner"]
    id: str = Field(min_length=1)
    platform: Platform | None = None
    title: str | None = Field(default=None, min_length=1)
    freshness: str | None = None
    url: str | None = None


class KnowledgeContextItem(KnowledgeSource):
    text: str = Field(min_length=1)
    payload: dict[str, Any] = Field(default_factory=dict)


class ChatAnswer(ContractModel):
    text: str = Field(min_length=1)
    sources: list[KnowledgeSource] = Field(default_factory=list)


class ToolCatalogItem(ContractModel):
    platform: Platform
    action: str = Field(min_length=1)
    description: str = Field(min_length=1)
    sideEffect: bool
    requiredInputs: list[str] = Field(default_factory=list)
    optionalInputs: list[str] = Field(default_factory=list)


class PlannerAudit(ContractModel):
    provider: str = Field(min_length=1)
    model: str | None = None
    status: PlannerAuditStatus
    promptHash: str | None = Field(default=None, min_length=1)
    rejectionReason: str | None = Field(default=None, min_length=1)
    metadata: dict[str, Any] = Field(default_factory=dict)


class PlannerChatRequest(ContractModel):
    userId: str = Field(min_length=1)
    conversationId: str | None = Field(default=None, min_length=1)
    message: str = Field(min_length=1)
    context: dict[str, Any] = Field(default_factory=dict)
    knowledge: list[KnowledgeContextItem] = Field(default_factory=list)
    toolCatalog: list[ToolCatalogItem] = Field(default_factory=list)


class PlannerChatResponse(ContractModel):
    intent: ChatIntent
    confidence: float = Field(ge=0, le=1)
    answer: ChatAnswer | None = None
    plan: ExecutionPlan | None = None
    clarificationQuestion: str | None = Field(default=None, min_length=1)
    unsupportedReason: str | None = Field(default=None, min_length=1)
    audit: PlannerAudit

    @model_validator(mode="after")
    def validate_intent_payload(self) -> "PlannerChatResponse":
        if self.intent == "answer" and self.answer is None:
            raise ValueError("Answer intent requires answer payload")
        if self.intent == "execution_plan" and self.plan is None:
            raise ValueError("Execution-plan intent requires plan payload")
        if self.intent == "clarification" and self.clarificationQuestion is None:
            raise ValueError("Clarification intent requires clarificationQuestion")
        if self.intent == "unsupported" and self.unsupportedReason is None:
            raise ValueError("Unsupported intent requires unsupportedReason")
        return self


class ModelToolAction(ContractModel):
    platform: Platform = Field(
        description="The platform that owns the requested tool action. Use only github, system, linkedin, or google."
    )
    action: str = Field(
        min_length=1,
        description=(
            "Canonical action name from the tool catalog. Use get_recent_commits, "
            "generate_milestone_summary, publish_post, or upsert_milestone."
        ),
    )
    input: dict[str, Any] = Field(
        default_factory=dict,
        description="Optional model-proposed inputs. Final worker inputs are resolved and validated by the planner.",
    )


class ModelDecision(ContractModel):
    intent: ChatIntent = Field(
        description="Route for the user message: answer, execution_plan, clarification, or unsupported."
    )
    confidence: float = Field(ge=0, le=1, description="Confidence in the selected route.")
    answer: str | None = Field(
        default=None,
        min_length=1,
        description="Required for answer intent. Plain assistant answer text.",
    )
    sourceIds: list[str] = Field(
        default_factory=list,
        description="IDs from provided knowledge that support the answer. Empty is allowed for safe general answers.",
    )
    clarificationQuestion: str | None = Field(
        default=None,
        min_length=1,
        description="Required for clarification intent. Ask a single specific question.",
    )
    unsupportedReason: str | None = Field(
        default=None,
        min_length=1,
        description="Required for unsupported intent. Explain the unsupported platform, action, or risk.",
    )
    parameters: dict[str, Any] = Field(
        default_factory=dict,
        description="Extracted non-secret planning parameters such as projectName, milestone, tone, or visibility.",
    )
    selectedResources: dict[str, Any] = Field(
        default_factory=dict,
        description="Resolved or user-selected resource hints from the provided resource context.",
    )
    toolActions: list[ModelToolAction] = Field(
        default_factory=list,
        description="Required for execution_plan intent. Ordered requested actions from the current tool catalog.",
    )

    @model_validator(mode="after")
    def validate_intent_payload(self) -> "ModelDecision":
        if self.intent == "answer" and not self.answer:
            raise ValueError("Answer intent requires answer text")
        if self.intent == "execution_plan" and not self.toolActions:
            raise ValueError("Execution-plan intent requires at least one tool action")
        if self.intent == "clarification" and not self.clarificationQuestion:
            raise ValueError("Clarification intent requires clarificationQuestion")
        if self.intent == "unsupported" and not self.unsupportedReason:
            raise ValueError("Unsupported intent requires unsupportedReason")
        return self


def model_to_dict(value: BaseModel) -> dict[str, Any]:
    return value.model_dump(mode="json", exclude_none=True)
