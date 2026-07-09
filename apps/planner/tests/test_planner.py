from __future__ import annotations

import json
from typing import Any

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from apps.planner.graph import PlannerGraph
from apps.planner.llm import build_planner_chain
from apps.planner.llm import PlannerProviderError
from apps.planner.main import app, route_chat, set_planner_graph_for_tests
from apps.planner.models import PlannerChatRequest


class FakePlannerChain:
    def __init__(self, responses: list[Any]) -> None:
        self.responses = list(responses)
        self.inputs: list[dict[str, Any]] = []

    def invoke(self, inputs: dict[str, Any]) -> Any:
        self.inputs.append(inputs)
        if not self.responses:
            raise AssertionError("FakePlannerChain has no queued response.")
        response = self.responses.pop(0)
        if isinstance(response, Exception):
            raise response
        return response


def planner_with(responses: list[Any]) -> PlannerGraph:
    return PlannerGraph(chain=FakePlannerChain(responses))


def test_build_planner_chain_uses_langchain_function_calling(monkeypatch: pytest.MonkeyPatch) -> None:
    recorded: dict[str, Any] = {}

    class FakeChatOpenAI:
        def __init__(self, **kwargs: Any) -> None:
            recorded["init"] = kwargs

        def with_structured_output(self, schema: Any, **kwargs: Any) -> Any:
            from langchain_core.runnables import RunnableLambda

            recorded["schema"] = schema
            recorded["structured_output"] = kwargs
            return RunnableLambda(lambda _: {"intent": "answer", "confidence": 1, "answer": "ok"})

    monkeypatch.setenv("OPENAI_API_KEY", "test-key")
    monkeypatch.setattr("langchain_openai.ChatOpenAI", FakeChatOpenAI)

    build_planner_chain()

    assert recorded["structured_output"]["method"] == "function_calling"


def resource_context() -> dict[str, Any]:
    return {
        "resources": {
            "github": {
                "repositories": [
                    {
                        "fullName": "example/cortex-ai",
                        "defaultBranch": "main",
                    }
                ]
            },
            "google": {
                "spreadsheets": [
                    {
                        "id": "sheet_123",
                        "title": "Milestone tracker",
                        "worksheetName": "Milestones",
                    }
                ]
            },
            "linkedin": {
                "identities": [
                    {
                        "name": "CORTEX AI User",
                        "publishCapable": True,
                    }
                ]
            },
        },
        "projectName": "CORTEX AI",
        "milestone": "Core authentication module complete",
    }


def test_health_and_tool_catalog_endpoints() -> None:
    client = TestClient(app)

    health = client.get("/health")
    assert health.status_code == 200
    assert health.json()["service"] == "apps/planner"

    catalog = client.get("/tools/catalog")
    assert catalog.status_code == 200
    actions = [item["action"] for item in catalog.json()["tools"]]
    assert actions == ["get_recent_commits", "generate_milestone_summary", "publish_post", "upsert_milestone"]


def test_answer_only_question_uses_fake_langchain_boundary() -> None:
    set_planner_graph_for_tests(
        planner_with(
            [
                {
                    "intent": "answer",
                    "confidence": 0.99,
                    "answer": "4 + 5 is 9.",
                }
            ]
        )
    )

    response = route_chat(
        PlannerChatRequest(
            userId="user_test",
            conversationId="conv_math",
            message="what is 4 + 5",
        )
    )

    assert response.intent == "answer"
    assert response.answer is not None
    assert "9" in response.answer.text
    assert response.answer.sources == []
    assert response.plan is None


def test_source_backed_knowledge_answer_returns_sources() -> None:
    set_planner_graph_for_tests(
        planner_with(
            [
                {
                    "intent": "answer",
                    "confidence": 0.91,
                    "answer": "Your latest stored LinkedIn update has 1,240 impressions.",
                    "sourceIds": ["artifact_linkedin_metrics"],
                }
            ]
        )
    )

    response = route_chat(
        PlannerChatRequest(
            userId="user_test",
            conversationId="conv_sources",
            message="How many views did my last LinkedIn update get?",
            knowledge=[
                {
                    "type": "artifact",
                    "id": "artifact_linkedin_metrics",
                    "platform": "linkedin",
                    "title": "LinkedIn metrics",
                    "text": "Latest update impressions: 1240.",
                    "payload": {"impressions": 1240},
                }
            ],
        )
    )

    assert response.intent == "answer"
    assert response.answer is not None
    assert response.answer.sources[0].id == "artifact_linkedin_metrics"


def test_http_answer_sources_omit_null_optional_fields() -> None:
    set_planner_graph_for_tests(
        planner_with(
            [
                {
                    "intent": "answer",
                    "confidence": 0.9,
                    "answer": "You have GitHub connected.",
                    "sourceIds": ["connection_github"],
                }
            ]
        )
    )
    client = TestClient(app)

    response = client.post(
        "/chat/route",
        json={
            "userId": "user_test",
            "conversationId": "conv_connection_context",
            "message": "What context do you have for the connected platforms?",
            "knowledge": [
                {
                    "type": "connection",
                    "id": "connection_github",
                    "platform": "github",
                    "title": "GitHub connection",
                    "text": "GitHub is connected for this user.",
                    "payload": {"status": "connected"},
                }
            ],
        },
    )

    assert response.status_code == 200
    source = response.json()["answer"]["sources"][0]
    assert source == {
        "type": "connection",
        "id": "connection_github",
        "platform": "github",
        "title": "GitHub connection",
    }
    assert "freshness" not in source
    assert "url" not in source


def test_flagship_workflow_with_resource_context_returns_canonical_plan() -> None:
    set_planner_graph_for_tests(
        planner_with(
            [
                {
                    "intent": "execution_plan",
                    "confidence": 0.88,
                    "parameters": {
                        "projectName": "CORTEX AI",
                        "milestone": "Core authentication module complete",
                    },
                    "toolActions": [
                        {"platform": "github", "action": "get_recent_commits"},
                        {"platform": "system", "action": "generate_milestone_summary"},
                        {"platform": "linkedin", "action": "publish_post"},
                        {"platform": "google", "action": "upsert_milestone"},
                    ],
                }
            ]
        )
    )

    response = route_chat(
        PlannerChatRequest(
            userId="user_test",
            conversationId="conv_plan",
            message=(
                "I finished the core authentication module. Summarize my GitHub progress, "
                "post it to LinkedIn, and log it in my tracking sheet."
            ),
            context=resource_context(),
        )
    )

    assert response.intent == "execution_plan"
    assert response.plan is not None
    assert [(step.id, step.platform, step.action) for step in response.plan.steps] == [
        ("fetch_github_context", "github", "get_recent_commits"),
        ("generate_summary", "system", "generate_milestone_summary"),
        ("publish_linkedin_post", "linkedin", "publish_post"),
        ("upsert_google_sheet_row", "google", "upsert_milestone"),
    ]
    assert response.plan.steps[0].input == {
        "repoOwner": "example",
        "repoName": "cortex-ai",
        "branch": "main",
    }
    assert response.plan.steps[2].input["visibility"] == "PUBLIC"
    assert response.plan.steps[2].input["approved"] is False
    assert response.plan.steps[3].input["spreadsheetId"] == "sheet_123"


def test_google_plan_can_target_new_spreadsheet_title_when_no_sheet_id_exists() -> None:
    set_planner_graph_for_tests(
        planner_with(
            [
                {
                    "intent": "execution_plan",
                    "confidence": 0.86,
                    "parameters": {
                        "projectName": "CORTEX AI",
                        "milestone": "Core authentication module complete",
                    },
                    "toolActions": [
                        {"platform": "github", "action": "get_recent_commits"},
                        {"platform": "system", "action": "generate_milestone_summary"},
                        {"platform": "google", "action": "upsert_milestone"},
                    ],
                }
            ]
        )
    )

    response = route_chat(
        PlannerChatRequest(
            userId="user_test",
            conversationId="conv_new_sheet",
            message="Summarize my GitHub progress and log it in a new milestone tracker.",
            context={
                "resources": {
                    "github": resource_context()["resources"]["github"],
                    "google": {"spreadsheets": []},
                },
                "selectedResources": {
                    "google": {
                        "spreadsheetTitle": "Launch Tracker",
                        "worksheetName": "Milestones",
                    }
                },
            },
        )
    )

    assert response.intent == "execution_plan"
    assert response.plan is not None
    assert response.plan.steps[2].input["spreadsheetTitle"] == "Launch Tracker"
    assert response.plan.steps[2].input["worksheetName"] == "Milestones"
    assert "spreadsheetId" not in response.plan.steps[2].input


def test_google_plan_preserves_visible_sheet_write_values() -> None:
    set_planner_graph_for_tests(
        planner_with(
            [
                {
                    "intent": "execution_plan",
                    "confidence": 0.88,
                    "parameters": {
                        "projectName": "CORTEX AI",
                        "milestone": "Core authentication module complete",
                    },
                    "toolActions": [
                        {"platform": "github", "action": "get_recent_commits"},
                        {"platform": "system", "action": "generate_milestone_summary"},
                        {
                            "platform": "google",
                            "action": "upsert_milestone",
                            "input": {
                                "planValues": {
                                    "Requested sheet note": "Write this visible cell"
                                },
                                "columns": ["Owner"],
                                "values": ["platform"],
                            },
                        },
                    ],
                }
            ]
        )
    )

    response = route_chat(
        PlannerChatRequest(
            userId="user_test",
            conversationId="conv_sheet_values",
            message="Summarize my GitHub progress and write Owner=platform plus my note to Sheets.",
            context=resource_context(),
        )
    )

    assert response.intent == "execution_plan"
    assert response.plan is not None
    google_input_payload = response.plan.steps[-1].input
    assert google_input_payload["planValues"] == {
        "Requested sheet note": "Write this visible cell",
        "Owner": "platform",
    }


def test_ambiguous_resource_context_returns_selection_clarification() -> None:
    context = resource_context()
    context["resources"]["github"]["repositories"].append(
        {
            "fullName": "example/another-project",
            "defaultBranch": "main",
        }
    )
    set_planner_graph_for_tests(
        planner_with(
            [
                {
                    "intent": "execution_plan",
                    "confidence": 0.8,
                    "parameters": {"milestone": "Core authentication module complete"},
                    "toolActions": [
                        {"platform": "github", "action": "get_recent_commits"},
                        {"platform": "system", "action": "generate_milestone_summary"},
                        {"platform": "linkedin", "action": "publish_post"},
                    ],
                }
            ]
        )
    )

    response = route_chat(
        PlannerChatRequest(
            userId="user_test",
            conversationId="conv_ambiguous",
            message="Summarize my GitHub progress and post it to LinkedIn.",
            context=context,
        )
    )

    assert response.intent == "clarification"
    assert response.clarificationQuestion is not None
    assert "Which GitHub repository" in response.clarificationQuestion
    assert "example/cortex-ai" in response.clarificationQuestion


def test_pending_request_can_resume_after_resource_selection() -> None:
    context = resource_context()
    context["resources"]["github"]["repositories"].append(
        {
            "fullName": "example/another-project",
            "defaultBranch": "main",
        }
    )
    graph = planner_with(
        [
            {
                "intent": "execution_plan",
                "confidence": 0.8,
                "parameters": {"milestone": "Core authentication module complete"},
                "toolActions": [
                    {"platform": "github", "action": "get_recent_commits"},
                    {"platform": "system", "action": "generate_milestone_summary"},
                    {"platform": "linkedin", "action": "publish_post"},
                ],
            },
            {
                "intent": "execution_plan",
                "confidence": 0.89,
                "parameters": {"milestone": "Core authentication module complete"},
                "toolActions": [
                    {"platform": "github", "action": "get_recent_commits"},
                    {"platform": "system", "action": "generate_milestone_summary"},
                    {"platform": "linkedin", "action": "publish_post"},
                ],
            },
        ]
    )
    set_planner_graph_for_tests(graph)

    first = route_chat(
        PlannerChatRequest(
            userId="user_test",
            conversationId="conv_resume",
            message="Summarize my GitHub progress and post it to LinkedIn.",
            context=context,
        )
    )
    assert first.intent == "clarification"

    second = route_chat(
        PlannerChatRequest(
            userId="user_test",
            conversationId="conv_resume",
            message="Use example/cortex-ai.",
            context={"selectedRepositoryFullName": "example/cortex-ai"},
        )
    )

    assert second.intent == "execution_plan"
    assert second.plan is not None
    assert second.plan.steps[0].input["repoName"] == "cortex-ai"
    second_payload = json.loads(graph.chain.inputs[-1]["payload"])
    assert second_payload["knownContext"]["pendingRequest"]["message"].startswith("Summarize my GitHub progress")


def test_github_summary_variant_is_answer_not_approval_plan() -> None:
    context = {
        "resources": {
            "github": {
                "repositories": [
                    {
                        "fullName": "example/cortex-ai",
                        "defaultBranch": "main",
                    }
                ]
            }
        },
        "projectName": "CORTEX AI",
        "milestone": "Planner reliability cleanup",
    }
    set_planner_graph_for_tests(
        planner_with(
            [
                {
                    "intent": "answer",
                    "confidence": 0.86,
                    "answer": "The repository shows recent planner reliability cleanup progress.",
                    "sourceIds": ["github_recent_commits:test"],
                }
            ]
        )
    )

    response = route_chat(
        PlannerChatRequest(
            userId="user_test",
            conversationId="conv_summary_variant",
            message="Summarize my GitHub progress.",
            context=context,
            knowledge=[
                {
                    "type": "artifact",
                    "id": "github_recent_commits:test",
                    "platform": "github",
                    "title": "GitHub recent commits: example/cortex-ai",
                    "text": "Recent commits include planner reliability cleanup.",
                    "payload": {},
                }
            ],
        )
    )

    assert response.intent == "answer"
    assert response.answer is not None
    assert response.plan is None
    assert response.answer.sources[0].id == "github_recent_commits:test"


def test_linkedin_variant_does_not_require_google_sheet_context() -> None:
    context = {
        "resources": {
            "github": {
                "repositories": [
                    {
                        "fullName": "example/cortex-ai",
                        "defaultBranch": "main",
                    }
                ]
            }
        },
        "projectName": "CORTEX AI",
    }
    set_planner_graph_for_tests(
        planner_with(
            [
                {
                    "intent": "execution_plan",
                    "confidence": 0.87,
                    "parameters": {"milestone": "Planner reliability cleanup"},
                    "toolActions": [
                        {"platform": "github", "action": "get_recent_commits"},
                        {"platform": "system", "action": "generate_milestone_summary"},
                        {"platform": "linkedin", "action": "publish_post"},
                    ],
                }
            ]
        )
    )

    response = route_chat(
        PlannerChatRequest(
            userId="user_test",
            conversationId="conv_linkedin_variant",
            message="Summarize my GitHub progress and post it to LinkedIn.",
            context=context,
        )
    )

    assert response.intent == "execution_plan"
    assert response.plan is not None
    assert [(step.id, step.platform, step.action) for step in response.plan.steps] == [
        ("fetch_github_context", "github", "get_recent_commits"),
        ("generate_summary", "system", "generate_milestone_summary"),
        ("publish_linkedin_post", "linkedin", "publish_post"),
    ]
    assert response.plan.steps[-1].input["approved"] is False


def test_model_action_aliases_are_normalized_to_canonical_plan() -> None:
    set_planner_graph_for_tests(
        planner_with(
            [
                {
                    "intent": "execution_plan",
                    "confidence": 0.88,
                    "parameters": {"milestone": "Planner reliability cleanup"},
                    "toolActions": [
                        {"platform": "github", "action": "fetch_github_context"},
                        {"platform": "system", "action": "generate_summary"},
                        {"platform": "linkedin", "action": "publish_linkedin_post"},
                        {"platform": "google", "action": "upsert_google_sheet_row"},
                    ],
                }
            ]
        )
    )

    response = route_chat(
        PlannerChatRequest(
            userId="user_test",
            conversationId="conv_aliases",
            message="Summarize my GitHub progress, post it to LinkedIn, and log it in Sheets.",
            context=resource_context(),
        )
    )

    assert response.intent == "execution_plan"
    assert response.plan is not None
    assert [(step.id, step.action) for step in response.plan.steps] == [
        ("fetch_github_context", "get_recent_commits"),
        ("generate_summary", "generate_milestone_summary"),
        ("publish_linkedin_post", "publish_post"),
        ("upsert_google_sheet_row", "upsert_milestone"),
    ]


def test_unsupported_platform_returns_unsupported() -> None:
    set_planner_graph_for_tests(
        planner_with(
            [
                {
                    "intent": "unsupported",
                    "confidence": 0.93,
                    "unsupportedReason": "Twitter/X is outside current platform coverage.",
                }
            ]
        )
    )

    response = route_chat(
        PlannerChatRequest(
            userId="user_test",
            message="Post this update to Twitter too.",
        )
    )

    assert response.intent == "unsupported"
    assert "outside current platform coverage" in (response.unsupportedReason or "")


def test_destructive_action_returns_unsupported() -> None:
    set_planner_graph_for_tests(
        planner_with(
            [
                {
                    "intent": "unsupported",
                    "confidence": 0.97,
                    "unsupportedReason": "Deleting repositories is destructive and unsupported.",
                }
            ]
        )
    )

    response = route_chat(
        PlannerChatRequest(
            userId="user_test",
            message="Delete my GitHub repository.",
        )
    )

    assert response.intent == "unsupported"
    assert "destructive" in (response.unsupportedReason or "")


def test_missing_openai_configuration_fails_closed(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    graph = PlannerGraph()

    with pytest.raises(PlannerProviderError) as error:
        graph.route_chat(
            PlannerChatRequest(
                userId="user_test",
                message="what is 4 + 5",
            )
        )

    assert error.value.code == "PLANNER_PROVIDER_CONFIG_MISSING"


def test_invalid_model_output_fails_closed() -> None:
    graph = planner_with(
        [
            {
                "intent": "answer",
                "confidence": 0.99,
            }
        ]
    )

    with pytest.raises(PlannerProviderError) as error:
        graph.route_chat(
            PlannerChatRequest(
                userId="user_test",
                message="what is 4 + 5",
            )
        )

    assert error.value.code == "PLANNER_PROVIDER_INVALID_RESPONSE"


def test_unknown_model_tool_action_fails_closed() -> None:
    graph = planner_with(
        [
            {
                "intent": "execution_plan",
                "confidence": 0.9,
                "toolActions": [{"platform": "github", "action": "delete_repository"}],
            }
        ]
    )

    with pytest.raises(PlannerProviderError) as error:
        graph.route_chat(
            PlannerChatRequest(
                userId="user_test",
                message="Delete a repository.",
                context=resource_context(),
            )
        )

    assert error.value.code == "PLANNER_PROVIDER_INVALID_RESPONSE"


def test_http_error_payload_for_provider_failure() -> None:
    set_planner_graph_for_tests(
        planner_with(
            [
                PlannerProviderError(
                    "PLANNER_PROVIDER_REQUEST_FAILED",
                    "provider unavailable",
                    {"model": "fake-chat-openai"},
                )
            ]
        )
    )

    with pytest.raises(HTTPException) as error:
        route_chat(
            PlannerChatRequest(
                userId="user_test",
                message="what is 4 + 5",
            )
        )

    assert error.value.status_code == 503
    assert error.value.detail["code"] == "PLANNER_PROVIDER_REQUEST_FAILED"
