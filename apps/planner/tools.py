from __future__ import annotations

from dataclasses import dataclass
from typing import Any

try:
    from .models import ExecutionPlan, ModelDecision, PlannerChatRequest, ToolCatalogItem, model_to_dict
except ImportError:  # pragma: no cover - supports uvicorn --app-dir apps/planner main:app
    from models import ExecutionPlan, ModelDecision, PlannerChatRequest, ToolCatalogItem, model_to_dict

SUPPORTED_TOOL_ACTIONS = {
    ("github", "get_recent_commits"),
    ("system", "generate_milestone_summary"),
    ("linkedin", "publish_post"),
    ("google", "upsert_milestone"),
}

CANONICAL_ACTION_ORDER = [
    ("github", "get_recent_commits"),
    ("system", "generate_milestone_summary"),
    ("linkedin", "publish_post"),
    ("google", "upsert_milestone"),
]

ACTION_ALIASES = {
    ("github", "fetch_github_context"): ("github", "get_recent_commits"),
    ("github", "get_commits"): ("github", "get_recent_commits"),
    ("github", "read_recent_commits"): ("github", "get_recent_commits"),
    ("system", "generate_summary"): ("system", "generate_milestone_summary"),
    ("system", "summarize_progress"): ("system", "generate_milestone_summary"),
    ("linkedin", "publish_linkedin_post"): ("linkedin", "publish_post"),
    ("linkedin", "draft_post"): ("linkedin", "publish_post"),
    ("google", "upsert_google_sheet_row"): ("google", "upsert_milestone"),
    ("google", "log_milestone"): ("google", "upsert_milestone"),
}

TOOL_CATALOG = [
    ToolCatalogItem(
        platform="github",
        action="get_recent_commits",
        description="Read repository metadata and recent commits for a connected GitHub repository.",
        sideEffect=False,
        requiredInputs=["repoOwner", "repoName"],
        optionalInputs=["branch", "since"],
    ),
    ToolCatalogItem(
        platform="system",
        action="generate_milestone_summary",
        description="Summarize retrieved platform context into professional milestone text.",
        sideEffect=False,
        requiredInputs=["sourceStepId"],
        optionalInputs=["tone"],
    ),
    ToolCatalogItem(
        platform="linkedin",
        action="publish_post",
        description="Create and publish a LinkedIn post only after explicit user approval.",
        sideEffect=True,
        requiredInputs=["sourceStepId", "approved"],
        optionalInputs=["visibility"],
    ),
    ToolCatalogItem(
        platform="google",
        action="upsert_milestone",
        description="Upsert a milestone row into a connected Google Sheet by stable workflow identity.",
        sideEffect=True,
        requiredInputs=["projectName", "milestone"],
        optionalInputs=["spreadsheetId", "spreadsheetTitle", "worksheetName", "planValues"],
    ),
]


@dataclass(frozen=True)
class PlanBuildResult:
    plan: ExecutionPlan | None = None
    clarification: str | None = None


@dataclass(frozen=True)
class GitHubResource:
    owner: str
    name: str
    branch: str
    title: str
    selected: bool = False
    is_default: bool = False


@dataclass(frozen=True)
class GoogleResource:
    spreadsheet_id: str | None
    worksheet_name: str | None
    title: str
    selected: bool = False
    is_default: bool = False


def tool_catalog_payload() -> list[dict[str, Any]]:
    return [model_to_dict(item) for item in TOOL_CATALOG]


def build_execution_plan(request: PlannerChatRequest, decision: ModelDecision, known_context: dict[str, Any]) -> PlanBuildResult:
    actions = requested_action_sequence(decision)
    context = merge_context(known_context, request.context, decision.selectedResources, decision.parameters)

    parameters = merge_dicts(context, decision.parameters)
    project_name = first_string(parameters, ["projectName", "project", "productName"]) or "CORTEX AI"
    milestone = first_string(parameters, ["milestone", "milestoneName", "achievement"]) or infer_milestone(request.message)
    tone = first_string(parameters, ["tone"]) or "professional"
    visibility = first_string(parameters, ["visibility"]) or "PUBLIC"
    if visibility not in {"PUBLIC", "CONNECTIONS"}:
        visibility = "PUBLIC"

    github: GitHubResource | None = None
    if action_requested(actions, "github", "get_recent_commits"):
        github_result = resolve_github_resource(context)
        if github_result is None:
            return PlanBuildResult(
                clarification=(
                    "Which connected GitHub repository should I use for this workflow? "
                    "Choose one from your GitHub resources or sync/connect GitHub first."
                )
            )
        if isinstance(github_result, list):
            return PlanBuildResult(clarification=resource_choice_question("GitHub repository", github_result))
        github = github_result

    google: GoogleResource | None = None
    if action_requested(actions, "google", "upsert_milestone"):
        google_result = resolve_google_resource(context)
        if google_result is None:
            return PlanBuildResult(
                clarification=(
                    "Which connected Google Sheet should I use for the milestone log? "
                    "Choose one from your Google resources or connect/sync Google Sheets first."
                )
            )
        if isinstance(google_result, list):
            return PlanBuildResult(clarification=resource_choice_question("Google Sheet", google_result))
        google = google_result

    steps: list[dict[str, Any]] = []
    if github:
        steps.append(github_step(github))
    if action_requested(actions, "system", "generate_milestone_summary"):
        steps.append(summary_step(tone, project_name, milestone))
    if action_requested(actions, "linkedin", "publish_post"):
        steps.append(linkedin_step(visibility))
    if google:
        steps.append(google_step(google, project_name, milestone, google_plan_values(decision)))

    plan = ExecutionPlan.model_validate(
        {
            "version": "1.0",
            "summary": plan_summary(actions),
            "steps": steps,
        }
    )

    return PlanBuildResult(plan=plan)


def validate_execution_plan(plan: ExecutionPlan) -> None:
    allowed = [
        [("fetch_github_context", "github", "get_recent_commits")],
        [
            ("fetch_github_context", "github", "get_recent_commits"),
            ("generate_summary", "system", "generate_milestone_summary"),
        ],
        [
            ("fetch_github_context", "github", "get_recent_commits"),
            ("generate_summary", "system", "generate_milestone_summary"),
            ("publish_linkedin_post", "linkedin", "publish_post"),
        ],
        [
            ("fetch_github_context", "github", "get_recent_commits"),
            ("generate_summary", "system", "generate_milestone_summary"),
            ("upsert_google_sheet_row", "google", "upsert_milestone"),
        ],
        [
            ("fetch_github_context", "github", "get_recent_commits"),
            ("generate_summary", "system", "generate_milestone_summary"),
            ("publish_linkedin_post", "linkedin", "publish_post"),
            ("upsert_google_sheet_row", "google", "upsert_milestone"),
        ],
    ]
    actual = [(step.id, step.platform, step.action) for step in plan.steps]
    if actual not in allowed:
        raise ValueError(f"Execution plan must use a supported canonical current-platform step subset. Got: {actual}")

    step_by_id = {step.id: step for step in plan.steps}
    if "fetch_github_context" in step_by_id:
        github_input = step_by_id["fetch_github_context"].input
        require_strings(github_input, ["repoOwner", "repoName", "branch"], "fetch_github_context")

    if "generate_summary" in step_by_id:
        summary_step_payload = step_by_id["generate_summary"]
        if summary_step_payload.dependsOn != ["fetch_github_context"]:
            raise ValueError("generate_summary must depend on fetch_github_context")
        require_strings(summary_step_payload.input, ["sourceStepId", "projectName", "milestone"], "generate_summary")

    if "publish_linkedin_post" in step_by_id:
        linkedin_step_payload = step_by_id["publish_linkedin_post"]
        if linkedin_step_payload.dependsOn != ["generate_summary"]:
            raise ValueError("publish_linkedin_post must depend on generate_summary")
        linkedin_input = linkedin_step_payload.input
        if linkedin_input.get("approved") is not False:
            raise ValueError("publish_linkedin_post must start with approved=false")
        if linkedin_input.get("visibility") not in {"PUBLIC", "CONNECTIONS"}:
            raise ValueError("publish_linkedin_post must include visibility PUBLIC or CONNECTIONS")

    if "upsert_google_sheet_row" in step_by_id:
        google_step_payload = step_by_id["upsert_google_sheet_row"]
        if google_step_payload.dependsOn != ["generate_summary"]:
            raise ValueError("upsert_google_sheet_row must depend on generate_summary")
        google_input_payload = google_step_payload.input
        require_strings(google_input_payload, ["sourceStepId", "projectName", "milestone"], "upsert_google_sheet_row")
        if not first_string(google_input_payload, ["spreadsheetId", "spreadsheetTitle"]):
            raise ValueError("upsert_google_sheet_row must include spreadsheetId or spreadsheetTitle")
        if "planValues" in google_input_payload and not isinstance(google_input_payload["planValues"], dict):
            raise ValueError("upsert_google_sheet_row planValues must be an object")


def validate_model_tool_actions(decision: ModelDecision) -> None:
    requested_action_sequence(decision)


def requested_action_sequence(decision: ModelDecision) -> list[tuple[str, str]]:
    requested: list[tuple[str, str]] = []
    seen: set[tuple[str, str]] = set()
    for action in decision.toolActions:
        canonical = canonical_model_action(action.platform, action.action)
        if canonical not in SUPPORTED_TOOL_ACTIONS:
            raise ValueError(f"Unsupported model tool action: {action.platform}.{action.action}")
        if canonical in seen:
            continue
        seen.add(canonical)
        requested.append(canonical)

    if not requested:
        raise ValueError("Execution-plan intent requires at least one supported tool action")

    expanded = set(requested)
    if any(action in expanded for action in [
        ("system", "generate_milestone_summary"),
        ("linkedin", "publish_post"),
        ("google", "upsert_milestone"),
    ]):
        expanded.add(("github", "get_recent_commits"))
        expanded.add(("system", "generate_milestone_summary"))

    return [action for action in CANONICAL_ACTION_ORDER if action in expanded]


def canonical_model_action(platform: str, action: str) -> tuple[str, str]:
    canonical = (platform, clean_token(action))
    return ACTION_ALIASES.get(canonical, canonical)


def action_requested(actions: list[tuple[str, str]], platform: str, action: str) -> bool:
    return (platform, action) in actions


def plan_summary(actions: list[tuple[str, str]]) -> str:
    if action_requested(actions, "linkedin", "publish_post") and action_requested(actions, "google", "upsert_milestone"):
        return "Plan a connected GitHub, LinkedIn, and Google Sheets milestone workflow."
    if action_requested(actions, "linkedin", "publish_post"):
        return "Plan a connected GitHub progress summary and LinkedIn update."
    if action_requested(actions, "google", "upsert_milestone"):
        return "Plan a connected GitHub progress summary and Google Sheets milestone log."
    if action_requested(actions, "system", "generate_milestone_summary"):
        return "Plan a connected GitHub progress summary."
    return "Plan a connected GitHub repository read."


def github_step(resource: GitHubResource) -> dict[str, Any]:
    return {
        "id": "fetch_github_context",
        "platform": "github",
        "action": "get_recent_commits",
        "dependsOn": [],
        "input": {
            "repoOwner": resource.owner,
            "repoName": resource.name,
            "branch": resource.branch,
        },
        "retryPolicy": {
            "maxAttempts": 3,
            "backoff": "exponential",
            "baseDelayMs": 30000,
        },
        "idempotencyKey": "planner:fetch_github_context",
    }


def summary_step(tone: str, project_name: str, milestone: str) -> dict[str, Any]:
    return {
        "id": "generate_summary",
        "platform": "system",
        "action": "generate_milestone_summary",
        "dependsOn": ["fetch_github_context"],
        "input": {
            "sourceStepId": "fetch_github_context",
            "tone": tone,
            "projectName": project_name,
            "milestone": milestone,
        },
        "retryPolicy": {
            "maxAttempts": 2,
            "backoff": "fixed",
            "baseDelayMs": 10000,
        },
        "idempotencyKey": "planner:generate_summary",
    }


def linkedin_step(visibility: str) -> dict[str, Any]:
    return {
        "id": "publish_linkedin_post",
        "platform": "linkedin",
        "action": "publish_post",
        "dependsOn": ["generate_summary"],
        "input": {
            "sourceStepId": "generate_summary",
            "visibility": visibility,
            "approved": False,
        },
        "retryPolicy": {
            "maxAttempts": 5,
            "backoff": "exponential",
            "baseDelayMs": 30000,
        },
        "idempotencyKey": "planner:publish_linkedin_post",
    }


def google_step(resource: GoogleResource, project_name: str, milestone: str, plan_values: dict[str, Any] | None = None) -> dict[str, Any]:
    return {
        "id": "upsert_google_sheet_row",
        "platform": "google",
        "action": "upsert_milestone",
        "dependsOn": ["generate_summary"],
        "input": google_input(resource, project_name, milestone, plan_values or {}),
        "retryPolicy": {
            "maxAttempts": 5,
            "backoff": "exponential",
            "baseDelayMs": 30000,
        },
        "idempotencyKey": "planner:upsert_google_sheet_row",
    }


def merge_context(*parts: dict[str, Any]) -> dict[str, Any]:
    merged: dict[str, Any] = {}
    for part in parts:
        merged = merge_dicts(merged, part)
    return merged


def merge_dicts(left: dict[str, Any], right: dict[str, Any]) -> dict[str, Any]:
    merged = dict(left)
    for key, value in right.items():
        if isinstance(value, dict) and isinstance(merged.get(key), dict):
            merged[key] = merge_dicts(merged[key], value)
        else:
            merged[key] = value
    return merged


def resolve_github_resource(context: dict[str, Any]) -> GitHubResource | list[GitHubResource] | None:
    for mapping in explicit_resource_mappings(context, "github"):
        explicit = github_from_mapping(mapping)
        if explicit:
            return explicit

    candidates = github_candidates(context)
    selected = select_candidate(candidates, context)
    if selected:
        return selected
    if len(candidates) == 1:
        return candidates[0]
    if len(candidates) > 1:
        return candidates
    return None


def resolve_google_resource(context: dict[str, Any]) -> GoogleResource | list[GoogleResource] | None:
    for mapping in explicit_resource_mappings(context, "google"):
        explicit = google_from_mapping(mapping)
        if explicit:
            return explicit

    candidates = google_candidates(context)
    selected = select_candidate(candidates, context)
    if selected:
        return selected
    if len(candidates) == 1:
        return candidates[0]
    if len(candidates) > 1:
        return candidates
    return None


def github_from_mapping(mapping: dict[str, Any]) -> GitHubResource | None:
    owner = first_string(mapping, ["repoOwner", "owner"])
    name = first_string(mapping, ["repoName", "name"])
    if not owner and isinstance(mapping.get("fullName"), str) and "/" in mapping["fullName"]:
        owner, name = split_full_name(mapping["fullName"])
    if not owner or not name:
        return None
    branch = first_string(mapping, ["branch", "defaultBranch"]) or "main"
    return GitHubResource(
        owner=owner,
        name=name,
        branch=branch,
        title=f"{owner}/{name}",
        selected=truthy(mapping.get("selected")),
        is_default=truthy(mapping.get("isDefault")) or truthy(mapping.get("default")),
    )


def google_from_mapping(mapping: dict[str, Any]) -> GoogleResource | None:
    spreadsheet_id = first_string(mapping, ["spreadsheetId", "sheetId", "id"])
    title = first_string(mapping, ["spreadsheetTitle", "title", "name", "selectedSpreadsheetTitle"])
    if not spreadsheet_id and not title:
        return None
    worksheet_name = first_string(mapping, ["worksheetName", "tabName", "range"])
    return GoogleResource(
        spreadsheet_id=spreadsheet_id,
        worksheet_name=worksheet_name,
        title=title or spreadsheet_id or "Google Sheet",
        selected=truthy(mapping.get("selected")),
        is_default=truthy(mapping.get("isDefault")) or truthy(mapping.get("default")),
    )


def github_candidates(context: dict[str, Any]) -> list[GitHubResource]:
    mappings = collect_nested_resource_mappings(context, "github", ["repositories", "repos", "candidateRepositories"])
    resources: list[GitHubResource] = []
    for mapping in mappings:
        resource = github_from_mapping(mapping)
        if resource:
            resources.append(resource)
    return dedupe(resources, lambda item: f"{item.owner}/{item.name}:{item.branch}")


def google_candidates(context: dict[str, Any]) -> list[GoogleResource]:
    mappings = collect_nested_resource_mappings(context, "google", ["spreadsheets", "sheets", "candidateSpreadsheets"])
    resources: list[GoogleResource] = []
    for mapping in mappings:
        resource = google_from_mapping(mapping)
        if resource:
            resources.append(resource)
    return dedupe(resources, lambda item: f"{item.spreadsheet_id or item.title}:{item.worksheet_name or ''}")


def collect_nested_resource_mappings(context: dict[str, Any], platform: str, collection_keys: list[str]) -> list[dict[str, Any]]:
    roots = [
        context,
        as_dict(context.get(platform)),
        as_dict(as_dict(context.get("resources")).get(platform)),
        as_dict(as_dict(context.get("resourceContext")).get(platform)),
        as_dict(as_dict(context.get("selectedResources")).get(platform)),
        as_dict(as_dict(context.get("defaults")).get(platform)),
    ]

    mappings: list[dict[str, Any]] = []
    for root in roots:
        for key in ["selected", "selectedResource", "default", "repository", "spreadsheet"]:
            value = root.get(key)
            if isinstance(value, dict):
                mappings.append(value)
        for key in collection_keys:
            value = root.get(key)
            if isinstance(value, list):
                mappings.extend([item for item in value if isinstance(item, dict)])
    return mappings


def explicit_resource_mappings(context: dict[str, Any], platform: str) -> list[dict[str, Any]]:
    return [
        context,
        as_dict(context.get(platform)),
        as_dict(as_dict(context.get("selectedResources")).get(platform)),
        as_dict(as_dict(context.get("defaults")).get(platform)),
        as_dict(as_dict(context.get("resources")).get(platform)),
    ]


def select_candidate(candidates: list[Any], context: dict[str, Any]) -> Any | None:
    if not candidates:
        return None

    selected_hints = selected_resource_hints(context)

    for candidate in candidates:
        if any(hint in candidate_titles(candidate) for hint in selected_hints):
            return candidate

    for candidate in candidates:
        if getattr(candidate, "selected", False) or getattr(candidate, "is_default", False):
            return candidate

    return None


def selected_resource_hints(context: dict[str, Any]) -> list[str]:
    keys = [
        "selectedResourceId",
        "selectedRepository",
        "selectedRepositoryFullName",
        "selectedSpreadsheetId",
        "selectedSpreadsheetTitle",
        "resourceId",
    ]
    roots = [
        context,
        as_dict(context.get("github")),
        as_dict(context.get("google")),
        as_dict(context.get("selectedResources")),
        as_dict(as_dict(context.get("selectedResources")).get("github")),
        as_dict(as_dict(context.get("selectedResources")).get("google")),
        as_dict(context.get("defaults")),
        as_dict(as_dict(context.get("defaults")).get("github")),
        as_dict(as_dict(context.get("defaults")).get("google")),
    ]

    hints: list[str] = []
    for root in roots:
        hint = first_string(root, keys)
        if hint:
            hints.append(hint)
        resource = github_from_mapping(root)
        if resource:
            hints.extend(candidate_titles(resource))
        sheet = google_from_mapping(root)
        if sheet:
            hints.extend(candidate_titles(sheet))
    return dedupe(hints, lambda item: item)


def candidate_titles(candidate: Any) -> list[str]:
    if isinstance(candidate, GitHubResource):
        return [candidate.title, candidate.name, f"{candidate.owner}/{candidate.name}"]
    if isinstance(candidate, GoogleResource):
        return [value for value in [candidate.title, candidate.spreadsheet_id] if value]
    return []


def resource_choice_question(label: str, resources: list[Any]) -> str:
    choices = ", ".join(candidate_titles(resource)[0] for resource in resources[:5])
    return f"Which {label} should I use? Choose one of: {choices}."


GOOGLE_PLAN_VALUE_KEYS = ["planValues", "row", "sheetRow", "values", "columns", "write", "milestoneLog"]
GOOGLE_CONTROL_INPUT_KEYS = {
    "sourceStepId",
    "spreadsheetId",
    "spreadsheetTitle",
    "worksheetName",
    "workflowId",
    "date",
    "projectName",
    "milestone",
    "repoUrl",
    "githubSummary",
    "linkedinStatus",
    "createdBy",
    "requestMetadata",
    *GOOGLE_PLAN_VALUE_KEYS,
}


def google_plan_values(decision: ModelDecision) -> dict[str, Any]:
    values: dict[str, Any] = {}
    for source in [decision.parameters, *google_tool_inputs(decision)]:
        merge_column_value_arrays(values, source.get("columns"), source.get("values"))
        for key in GOOGLE_PLAN_VALUE_KEYS:
            if key in {"columns", "values"} and isinstance(source.get("columns"), list) and isinstance(source.get("values"), list):
                continue
            merge_google_plan_values(values, source.get(key))

    for source in google_tool_inputs(decision):
        for key, value in source.items():
            if key not in GOOGLE_CONTROL_INPUT_KEYS:
                values[key] = value

    return values


def google_tool_inputs(decision: ModelDecision) -> list[dict[str, Any]]:
    inputs: list[dict[str, Any]] = []
    for action in decision.toolActions:
        if canonical_model_action(action.platform, action.action) == ("google", "upsert_milestone"):
            inputs.append(action.input)
    return inputs


def merge_google_plan_values(target: dict[str, Any], source: Any) -> None:
    if isinstance(source, dict):
        target.update(source)
        return

    if isinstance(source, list):
        for index, value in enumerate(source, start=1):
            target[f"value_{index}"] = value


def merge_column_value_arrays(target: dict[str, Any], columns: Any, values: Any) -> None:
    if not isinstance(columns, list) or not isinstance(values, list):
        return

    for index, column in enumerate(columns):
        if isinstance(column, str) and column.strip():
            target[column] = values[index] if index < len(values) else None


def google_input(resource: GoogleResource, project_name: str, milestone: str, plan_values: dict[str, Any]) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "sourceStepId": "generate_summary",
        "projectName": project_name,
        "milestone": milestone,
    }
    if resource.spreadsheet_id:
        payload["spreadsheetId"] = resource.spreadsheet_id
    if resource.title:
        payload["spreadsheetTitle"] = resource.title
    if resource.worksheet_name:
        payload["worksheetName"] = resource.worksheet_name
    if plan_values:
        payload["planValues"] = plan_values
    return payload


def first_string(mapping: dict[str, Any], keys: list[str]) -> str | None:
    for key in keys:
        value = mapping.get(key)
        if isinstance(value, str) and value.strip():
            return clean_token(value)
    return None


def infer_milestone(message: str) -> str:
    stripped = message.strip().rstrip(".")
    if len(stripped) <= 100:
        return stripped
    return f"{stripped[:97]}..."


def require_strings(payload: dict[str, Any], keys: list[str], step_id: str) -> None:
    for key in keys:
        if not isinstance(payload.get(key), str) or not payload[key].strip():
            raise ValueError(f"{step_id} is missing required string input: {key}")


def split_full_name(full_name: str) -> tuple[str | None, str | None]:
    parts = full_name.split("/", 1)
    if len(parts) != 2:
        return None, None
    return clean_token(parts[0]), clean_token(parts[1])


def clean_token(value: str) -> str:
    return value.strip().strip("`'\"").rstrip(".,;:")


def as_dict(value: Any) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def truthy(value: Any) -> bool:
    return value is True or value == "true" or value == "1"


def dedupe(items: list[Any], key: Any) -> list[Any]:
    seen: set[str] = set()
    unique: list[Any] = []
    for item in items:
        item_key = key(item)
        if item_key in seen:
            continue
        seen.add(item_key)
        unique.append(item)
    return unique
