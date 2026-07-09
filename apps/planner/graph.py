from __future__ import annotations

import logging
from typing import Any, TypedDict
from uuid import uuid4

try:
    from langgraph.checkpoint.memory import MemorySaver
    from langgraph.graph import END, StateGraph
except Exception as import_error:  # pragma: no cover - dependency validation happens at runtime/import time
    MemorySaver = None
    StateGraph = None
    END = "__end__"
    LANGGRAPH_IMPORT_ERROR = import_error
else:
    LANGGRAPH_IMPORT_ERROR = None

try:
    from .llm import (
        PlannerProviderError,
        build_planner_chain,
        invoke_planner_chain,
        planner_model_name,
    )
    from .models import (
        ChatAnswer,
        KnowledgeSource,
        ModelDecision,
        PlannerAudit,
        PlannerChatRequest,
        PlannerChatResponse,
        model_to_dict,
    )
    from .tools import build_execution_plan, merge_context, validate_execution_plan
except ImportError:  # pragma: no cover - supports uvicorn --app-dir apps/planner main:app
    from llm import (
        PlannerProviderError,
        build_planner_chain,
        invoke_planner_chain,
        planner_model_name,
    )
    from models import (
        ChatAnswer,
        KnowledgeSource,
        ModelDecision,
        PlannerAudit,
        PlannerChatRequest,
        PlannerChatResponse,
        model_to_dict,
    )
    from tools import build_execution_plan, merge_context, validate_execution_plan

logger = logging.getLogger("cortex.planner.graph")


class PlannerState(TypedDict, total=False):
    request: dict[str, Any]
    force_intent: str | None
    thread_id: str
    route: str
    decision: dict[str, Any]
    pending_request: dict[str, Any] | None
    known_context: dict[str, Any]
    response: dict[str, Any]
    prompt_hash: str


class PlannerGraph:
    def __init__(self, chain: Any | None = None) -> None:
        if LANGGRAPH_IMPORT_ERROR is not None or StateGraph is None or MemorySaver is None:
            raise PlannerProviderError(
                "PLANNER_GRAPH_DEPENDENCY_MISSING",
                f"langgraph is required for planner runtime: {LANGGRAPH_IMPORT_ERROR}",
            )

        self.chain = chain
        self._compiled = self._build_graph()

    def route_chat(self, request: PlannerChatRequest, force_intent: str | None = None) -> PlannerChatResponse:
        thread_id = planner_thread_id(request)
        state: PlannerState = {
            "request": model_to_dict(request),
            "force_intent": force_intent,
            "thread_id": thread_id,
        }

        try:
            result = self._compiled.invoke(state, config={"configurable": {"thread_id": thread_id}})
        except PlannerProviderError:
            raise
        except Exception as error:
            raise PlannerProviderError(
                "PLANNER_GRAPH_FAILED",
                f"Planner graph failed: {error}",
                {"threadId": thread_id, "errorType": type(error).__name__},
            ) from error

        try:
            return PlannerChatResponse.model_validate(result["response"])
        except Exception as error:
            raise PlannerProviderError(
                "PLANNER_GRAPH_INVALID_RESPONSE",
                f"Planner graph produced an invalid response: {error}",
                {"threadId": thread_id, "errorType": type(error).__name__},
            ) from error

    def _build_graph(self) -> Any:
        builder = StateGraph(PlannerState)
        builder.add_node("classify", self._classify)
        builder.add_node("answer", self._answer)
        builder.add_node("plan", self._plan)
        builder.add_node("clarify", self._clarify)
        builder.add_node("unsupported", self._unsupported)
        builder.add_node("validate_response", self._validate_response)
        builder.set_entry_point("classify")
        builder.add_conditional_edges(
            "classify",
            lambda state: state["route"],
            {
                "answer": "answer",
                "execution_plan": "plan",
                "clarification": "clarify",
                "unsupported": "unsupported",
            },
        )
        builder.add_edge("answer", "validate_response")
        builder.add_edge("plan", "validate_response")
        builder.add_edge("clarify", "validate_response")
        builder.add_edge("unsupported", "validate_response")
        builder.add_edge("validate_response", END)
        return builder.compile(checkpointer=MemorySaver())

    def _classify(self, state: PlannerState) -> PlannerState:
        request = request_from_state(state)
        known_context = merge_context(state.get("known_context") or {}, request.context)
        pending_request = pending_request_from_state(state)
        if pending_request:
            known_context = merge_context(
                known_context,
                {
                    "pendingRequest": {
                        "message": pending_request.message,
                        "context": pending_request.context,
                    }
                },
            )

        try:
            decision, prompt_hash = invoke_planner_chain(
                self._planner_chain(),
                request,
                known_context=known_context,
                force_intent=state.get("force_intent"),
            )
        except PlannerProviderError:
            raise
        except Exception as error:
            raise PlannerProviderError(
                "PLANNER_PROVIDER_INVALID_RESPONSE",
                f"Planner model response validation failed: {error}",
                {"model": planner_model_name(), "errorType": type(error).__name__},
            ) from error

        route = route_for_decision(decision, state.get("force_intent"))
        logger.info(
            "graph.classify threadId=%s route=%s modelIntent=%s confidence=%.2f actions=%s sources=%s",
            state.get("thread_id"),
            route,
            decision.intent,
            decision.confidence,
            [f"{action.platform}.{action.action}" for action in decision.toolActions],
            decision.sourceIds,
        )
        return {
            "decision": model_to_dict(decision),
            "route": route,
            "known_context": known_context,
            "prompt_hash": prompt_hash,
        }

    def _answer(self, state: PlannerState) -> PlannerState:
        request = request_from_state(state)
        decision = decision_from_state(state)
        if not decision.answer:
            raise PlannerProviderError(
                "PLANNER_PROVIDER_INVALID_RESPONSE",
                "Answer intent requires answer text from the model.",
                provider_metadata(self, state),
            )

        response = PlannerChatResponse(
            intent="answer",
            confidence=decision.confidence,
            answer=ChatAnswer(text=decision.answer, sources=answer_sources(request, decision)),
            audit=self._audit("ok", state),
        )
        logger.info(
            "graph.answer threadId=%s sources=%s",
            state.get("thread_id"),
            len(response.answer.sources) if response.answer else 0,
        )
        return {"response": model_to_dict(response)}

    def _plan(self, state: PlannerState) -> PlannerState:
        request = planning_request_from_state(state)
        decision = decision_from_state(state)

        try:
            result = build_execution_plan(request, decision, state.get("known_context") or {})
        except Exception as error:
            raise PlannerProviderError(
                "PLANNER_PROVIDER_INVALID_RESPONSE",
                f"Planner action validation failed: {error}",
                provider_metadata(self, state),
            ) from error

        if result.clarification:
            logger.info(
                "graph.plan.clarification threadId=%s question=%s",
                state.get("thread_id"),
                truncate_for_log(result.clarification),
            )
            response = PlannerChatResponse(
                intent="clarification",
                confidence=min(decision.confidence, 0.8),
                clarificationQuestion=result.clarification,
                audit=self._audit("ok", state, {"langGraphRoute": "clarification"}),
            )
            return {
                "response": model_to_dict(response),
                "pending_request": model_to_dict(pending_request_from_state(state) or request),
            }

        if result.plan is None:
            raise PlannerProviderError(
                "PLANNER_PROVIDER_INVALID_RESPONSE",
                "Planner did not produce a plan or clarification.",
                provider_metadata(self, state),
            )

        response = PlannerChatResponse(
            intent="execution_plan",
            confidence=decision.confidence,
            plan=result.plan,
            audit=self._audit("ok", state),
        )
        logger.info(
            "graph.plan.ok threadId=%s steps=%s",
            state.get("thread_id"),
            [f"{step.id}:{step.platform}.{step.action}" for step in response.plan.steps] if response.plan else [],
        )
        return {
            "response": model_to_dict(response),
            "pending_request": None,
        }

    def _clarify(self, state: PlannerState) -> PlannerState:
        request = request_from_state(state)
        decision = decision_from_state(state)
        if not decision.clarificationQuestion:
            raise PlannerProviderError(
                "PLANNER_PROVIDER_INVALID_RESPONSE",
                "Clarification intent requires a clarification question from the model.",
                provider_metadata(self, state),
            )

        response = PlannerChatResponse(
            intent="clarification",
            confidence=decision.confidence,
            clarificationQuestion=decision.clarificationQuestion,
            audit=self._audit("ok", state),
        )
        logger.info(
            "graph.clarify threadId=%s question=%s",
            state.get("thread_id"),
            truncate_for_log(decision.clarificationQuestion),
        )
        return {
            "response": model_to_dict(response),
            "pending_request": model_to_dict(pending_request_from_state(state) or request),
        }

    def _unsupported(self, state: PlannerState) -> PlannerState:
        decision = decision_from_state(state)
        if not decision.unsupportedReason:
            raise PlannerProviderError(
                "PLANNER_PROVIDER_INVALID_RESPONSE",
                "Unsupported intent requires an unsupported reason from the model.",
                provider_metadata(self, state),
            )

        response = PlannerChatResponse(
            intent="unsupported",
            confidence=decision.confidence,
            unsupportedReason=decision.unsupportedReason,
            audit=self._audit("unsupported", state, {"rejectionReason": decision.unsupportedReason}),
        )
        logger.info(
            "graph.unsupported threadId=%s reason=%s",
            state.get("thread_id"),
            truncate_for_log(decision.unsupportedReason),
        )
        return {"response": model_to_dict(response)}

    def _validate_response(self, state: PlannerState) -> PlannerState:
        try:
            response = PlannerChatResponse.model_validate(state["response"])
            if response.plan:
                validate_execution_plan(response.plan)
        except Exception as error:
            raise PlannerProviderError(
                "PLANNER_PROVIDER_INVALID_RESPONSE",
                f"Planner response validation failed: {error}",
                provider_metadata(self, state),
            ) from error

        return {"response": model_to_dict(response)}

    def _audit(
        self,
        status: str,
        state: PlannerState,
        metadata: dict[str, Any] | None = None,
    ) -> PlannerAudit:
        merged_metadata = {
            "langGraph": True,
            "langGraphThreadId": state.get("thread_id"),
            "langGraphRoute": state.get("route"),
            **(metadata or {}),
        }
        rejection_reason = merged_metadata.pop("rejectionReason", None)
        return PlannerAudit(
            provider="openai",
            model=planner_model_name(),
            status=status,  # type: ignore[arg-type]
            promptHash=state.get("prompt_hash"),
            rejectionReason=rejection_reason,
            metadata=merged_metadata,
        )

    def _planner_chain(self) -> Any:
        if self.chain is None:
            self.chain = build_planner_chain()
        return self.chain


def route_for_decision(decision: ModelDecision, force_intent: str | None) -> str:
    if decision.intent == "unsupported":
        return "unsupported"
    if force_intent in {"answer", "execution_plan"}:
        return force_intent
    return decision.intent


def planner_thread_id(request: PlannerChatRequest) -> str:
    if request.conversationId:
        return f"{request.userId}:{request.conversationId}"
    return f"{request.userId}:ephemeral:{uuid4()}"


def request_from_state(state: PlannerState) -> PlannerChatRequest:
    return PlannerChatRequest.model_validate(state["request"])


def pending_request_from_state(state: PlannerState) -> PlannerChatRequest | None:
    pending = state.get("pending_request")
    if not pending:
        return None
    return PlannerChatRequest.model_validate(pending)


def planning_request_from_state(state: PlannerState) -> PlannerChatRequest:
    request = request_from_state(state)
    pending = pending_request_from_state(state)
    if not pending:
        return request

    return PlannerChatRequest(
        userId=request.userId,
        conversationId=request.conversationId or pending.conversationId,
        message=f"{pending.message}\n\nUser clarification: {request.message}",
        context=merge_context(pending.context, request.context),
        knowledge=merge_knowledge(pending.knowledge, request.knowledge),
        toolCatalog=request.toolCatalog or pending.toolCatalog,
    )


def merge_knowledge(left: list[Any], right: list[Any]) -> list[Any]:
    merged: list[Any] = []
    seen: set[str] = set()
    for item in [*left, *right]:
        item_id = getattr(item, "id", None)
        if isinstance(item_id, str) and item_id in seen:
            continue
        if isinstance(item_id, str):
            seen.add(item_id)
        merged.append(item)
    return merged


def decision_from_state(state: PlannerState) -> ModelDecision:
    return ModelDecision.model_validate(state["decision"])


def answer_sources(request: PlannerChatRequest, decision: ModelDecision) -> list[KnowledgeSource]:
    if not decision.sourceIds:
        return []

    source_ids = set(decision.sourceIds)
    return [
        KnowledgeSource.model_validate(model_to_dict(item))
        for item in request.knowledge
        if item.id in source_ids
    ]


def provider_metadata(graph: PlannerGraph, state: PlannerState) -> dict[str, Any]:
    return {
        "promptHash": state.get("prompt_hash"),
        "model": planner_model_name(),
        "provider": "openai",
        "langGraphThreadId": state.get("thread_id"),
        "langGraphRoute": state.get("route"),
    }


def truncate_for_log(value: str, limit: int = 220) -> str:
    compact = " ".join(value.split())
    if len(compact) <= limit:
        return compact
    return f"{compact[:limit]}..."
