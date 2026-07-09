from __future__ import annotations

from datetime import datetime, timezone
import logging
import os
from typing import Any

from fastapi import FastAPI, HTTPException

try:
    from .graph import PlannerGraph
    from .llm import PlannerProviderError
    from .models import PlannerChatRequest, PlannerChatResponse, model_to_dict
    from .tools import tool_catalog_payload
except ImportError:  # pragma: no cover - supports uvicorn --app-dir apps/planner main:app
    from graph import PlannerGraph
    from llm import PlannerProviderError
    from models import PlannerChatRequest, PlannerChatResponse, model_to_dict
    from tools import tool_catalog_payload

VERSION = "0.1.0"
SERVICE_NAME = "apps/planner"

logging.basicConfig(
    level=os.getenv("PLANNER_LOG_LEVEL", "INFO").upper(),
    format="%(asctime)s %(levelname)s %(name)s %(message)s",
)
logger = logging.getLogger("cortex.planner")

app = FastAPI(title="CORTEX AI Planner", version=VERSION)
_planner_graph = PlannerGraph()


@app.get("/health")
def health() -> dict[str, str]:
    return {
        "service": SERVICE_NAME,
        "status": "ok",
        "timestamp": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "version": VERSION,
    }


@app.get("/tools/catalog")
def tools_catalog() -> dict[str, Any]:
    return {
        "tools": tool_catalog_payload(),
    }


@app.post("/chat/route", response_model=PlannerChatResponse, response_model_exclude_none=True)
def chat_route(request: PlannerChatRequest) -> PlannerChatResponse:
    return route_chat(request)


@app.post("/plan", response_model=PlannerChatResponse, response_model_exclude_none=True)
def plan(request: PlannerChatRequest) -> PlannerChatResponse:
    return route_chat(request, force_intent="execution_plan")


@app.post("/answer", response_model=PlannerChatResponse, response_model_exclude_none=True)
def answer(request: PlannerChatRequest) -> PlannerChatResponse:
    return route_chat(request, force_intent="answer")


def route_chat(request: PlannerChatRequest, force_intent: str | None = None) -> PlannerChatResponse:
    logger.info(
        "route_chat.start userId=%s conversationId=%s forceIntent=%s message=%s",
        request.userId,
        request.conversationId,
        force_intent,
        truncate_for_log(request.message),
    )
    try:
        response = _planner_graph.route_chat(request, force_intent=force_intent)
        logger.info(
            "route_chat.ok userId=%s conversationId=%s intent=%s confidence=%.2f hasPlan=%s sources=%s",
            request.userId,
            request.conversationId,
            response.intent,
            response.confidence,
            response.plan is not None,
            len(response.answer.sources) if response.answer else 0,
        )
        return response
    except PlannerProviderError as error:
        logger.exception(
            "route_chat.error userId=%s conversationId=%s code=%s message=%s metadata=%s",
            request.userId,
            request.conversationId,
            error.code,
            error.message,
            error.metadata,
        )
        raise planner_http_error(error) from error


def set_planner_graph_for_tests(graph: PlannerGraph) -> None:
    global _planner_graph
    _planner_graph = graph


def planner_http_error(error: PlannerProviderError) -> HTTPException:
    if error.code in {
        "PLANNER_PROVIDER_CONFIG_MISSING",
        "PLANNER_PROVIDER_DEPENDENCY_MISSING",
        "PLANNER_PROVIDER_REQUEST_FAILED",
        "PLANNER_GRAPH_DEPENDENCY_MISSING",
    }:
        status_code = 503
    elif error.code in {
        "PLANNER_PROVIDER_INVALID_RESPONSE",
        "PLANNER_GRAPH_INVALID_RESPONSE",
    }:
        status_code = 502
    else:
        status_code = 500

    return HTTPException(
        status_code=status_code,
        detail={
            "code": error.code,
            "message": error.message,
            "metadata": model_to_dict_like(error.metadata),
        },
    )


def model_to_dict_like(value: Any) -> dict[str, Any]:
    if isinstance(value, dict):
        return value
    return model_to_dict(value) if hasattr(value, "model_dump") else {}


def truncate_for_log(value: str, limit: int = 220) -> str:
    compact = " ".join(value.split())
    if len(compact) <= limit:
        return compact
    return f"{compact[:limit]}..."
