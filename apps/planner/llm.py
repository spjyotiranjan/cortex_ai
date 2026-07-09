from __future__ import annotations

import hashlib
import json
import os
from typing import Any

try:
    from .models import ModelDecision, PlannerChatRequest, model_to_dict
except ImportError:  # pragma: no cover - supports uvicorn --app-dir apps/planner main:app
    from models import ModelDecision, PlannerChatRequest, model_to_dict


class PlannerProviderError(Exception):
    def __init__(self, code: str, message: str, metadata: dict[str, Any] | None = None) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.metadata = metadata or {}


SYSTEM_PROMPT = """
You are the CORTEX AI planner.

Return structured data matching the ModelDecision schema.

Rules:
- Classify each message as exactly one of: answer, execution_plan, clarification, or unsupported.
- Use answer for safe general questions and read-only Q&A. Simple arithmetic like "what is 4 + 5" is answer.
- Use answer when the user asks to inspect, explain, compare, or summarize connected-platform context and no external write/publish/update is requested. This includes questions about GitHub repositories, commits, progress, prior runs, artifacts, memories, graph nodes, and "what happened last time" when relevant knowledge is provided.
- Use execution_plan only when the user asks CORTEX to perform a workflow that includes an external side effect or persisted platform update, such as publishing to LinkedIn, writing/upserting/logging to Google Sheets, or another supported write action.
- Use clarification only when the user's intent or resource choice is ambiguous.
- Use unsupported for unsupported platforms, destructive actions, direct credential requests, or actions outside current coverage.
- Do not call tools, APIs, MCP services, queues, databases, or external platforms.
- Use only current-platform capabilities: GitHub, LinkedIn, Google Sheets, and system summary.
- For execution plans, select resources from the provided connected-account resource context.
- Do not ask users for raw repo owners, repo names, LinkedIn author URNs, or Google spreadsheet IDs when context contains selectable resources.
- If resources are missing or ambiguous, return clarification with readable choices or connect/sync guidance.
- Safe general questions may be answered without sources.
- User/platform/history answers should cite sourceIds from provided knowledge.
- Unsupported platforms, unsupported actions, and destructive requests must be unsupported.
- For execution_plan, toolActions is required. Use only these canonical action names:
  - github.get_recent_commits for reading connected GitHub repository progress.
  - system.generate_milestone_summary for summarizing retrieved GitHub progress.
  - linkedin.publish_post for creating a LinkedIn post after later user approval.
  - google.upsert_milestone for logging a milestone to a connected Google Sheet.
- Do not use step IDs like fetch_github_context, generate_summary, publish_linkedin_post, or upsert_google_sheet_row as action names.
- Do not return execution_plan for only github.get_recent_commits or only github.get_recent_commits plus system.generate_milestone_summary. Those are read-only answer requests when no write/publish/log action is requested.
- For the current executor, LinkedIn publishing and Google milestone logging depend on GitHub progress summary. Include github.get_recent_commits and system.generate_milestone_summary when a request asks to share or log GitHub/professional progress.
- When the user specifies what should be written to Google Sheets, put those visible row values in the google.upsert_milestone tool input as planValues or a row-like object. Do not hide sheet row content only in metadata.
- When knownContext.pendingRequest exists, treat the current message as a possible clarification answer for that pending request.
{force_instruction}
""".strip()


def build_planner_chain() -> Any:
    """Build the production LangChain chain: prompt | ChatOpenAI structured output."""

    api_key = os.getenv("OPENAI_API_KEY")
    model_name = planner_model_name()
    if not api_key:
        raise PlannerProviderError(
            "PLANNER_PROVIDER_CONFIG_MISSING",
            "OPENAI_API_KEY is required for planner runtime.",
            {"model": model_name},
        )

    try:
        from langchain_core.prompts import ChatPromptTemplate
        from langchain_openai import ChatOpenAI
    except Exception as error:
        raise PlannerProviderError(
            "PLANNER_PROVIDER_DEPENDENCY_MISSING",
            f"langchain-openai and langchain-core are required for planner runtime: {error}",
            {"model": model_name, "errorType": type(error).__name__},
        ) from error

    chat_model_kwargs: dict[str, Any] = {
        "model": model_name,
        "api_key": api_key,
        "timeout": float(os.getenv("OPENAI_PLANNER_TIMEOUT_SECONDS", "20")),
        "temperature": float(os.getenv("OPENAI_PLANNER_TEMPERATURE", "0")),
        "max_retries": int(os.getenv("OPENAI_PLANNER_MAX_RETRIES", "2")),
    }
    base_url = os.getenv("OPENAI_BASE_URL")
    if base_url:
        chat_model_kwargs["base_url"] = base_url

    prompt = ChatPromptTemplate.from_messages(
        [
            ("system", SYSTEM_PROMPT),
            ("human", "{payload}"),
        ]
    )
    chat_model = ChatOpenAI(**chat_model_kwargs)
    return prompt | chat_model.with_structured_output(ModelDecision, method="function_calling")


def invoke_planner_chain(
    chain: Any,
    request: PlannerChatRequest,
    *,
    known_context: dict[str, Any],
    force_intent: str | None = None,
) -> tuple[ModelDecision, str]:
    inputs = planner_prompt_inputs(request, known_context, force_intent)
    prompt_hash = prompt_hash_for(inputs)

    try:
        result = chain.invoke(inputs)
    except PlannerProviderError:
        raise
    except Exception as error:
        raise PlannerProviderError(
            "PLANNER_PROVIDER_REQUEST_FAILED",
            f"OpenAI planner request failed: {error}",
            {"promptHash": prompt_hash, "model": planner_model_name(), "errorType": type(error).__name__},
        ) from error

    try:
        return coerce_model_decision(result), prompt_hash
    except Exception as error:
        raise PlannerProviderError(
            "PLANNER_PROVIDER_INVALID_RESPONSE",
            f"OpenAI planner response validation failed: {error}",
            {"promptHash": prompt_hash, "model": planner_model_name(), "errorType": type(error).__name__},
        ) from error


def planner_prompt_inputs(
    request: PlannerChatRequest,
    known_context: dict[str, Any],
    force_intent: str | None,
) -> dict[str, str]:
    force_instruction = ""
    if force_intent:
        force_instruction = (
            f"The endpoint prefers the {force_intent} route. Honor that route unless the request is unsupported "
            "or missing required context."
        )

    payload = {
        "userId": request.userId,
        "conversationId": request.conversationId,
        "message": request.message,
        "context": request.context,
        "knownContext": known_context,
        "knowledge": [model_to_dict(item) for item in request.knowledge],
        "toolCatalog": planner_tool_catalog(request),
    }
    return {
        "force_instruction": force_instruction,
        "payload": json.dumps(payload, sort_keys=True, ensure_ascii=False),
    }


def prompt_hash_for(inputs: dict[str, str]) -> str:
    return hashlib.sha256(json.dumps(inputs, sort_keys=True).encode("utf-8")).hexdigest()


def planner_tool_catalog(request: PlannerChatRequest) -> list[dict[str, Any]]:
    if request.toolCatalog:
        return [model_to_dict(item) for item in request.toolCatalog]

    try:
        from .tools import tool_catalog_payload
    except ImportError:  # pragma: no cover - supports uvicorn --app-dir apps/planner main:app
        from tools import tool_catalog_payload

    return tool_catalog_payload()


def coerce_model_decision(result: Any) -> ModelDecision:
    if isinstance(result, ModelDecision):
        return result
    if isinstance(result, dict):
        return ModelDecision.model_validate(result)
    if hasattr(result, "model_dump"):
        return ModelDecision.model_validate(result.model_dump())
    return ModelDecision.model_validate(result)


def planner_model_name() -> str:
    return os.getenv("OPENAI_PLANNER_MODEL", "gpt-4.1-mini")
