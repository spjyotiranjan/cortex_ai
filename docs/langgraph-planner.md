# Simplified LangGraph Planner Architecture

This document is the source of truth for rebuilding `apps/planner` after the planner module was cleared.

The goal is a small LangGraph/LangChain planner that is compatible with the existing CORTEX API, Saga, worker, and MCP boundaries.

## Boundary Rule

The planner reasons and returns structured JSON. It does not execute work.

Allowed:

- Classify chat as `answer`, `execution_plan`, `clarification`, or `unsupported`.
- Answer safe general questions, such as arithmetic, without sources.
- Answer user/platform/history questions from `knowledge` context with sources when provided.
- Generate current-platform execution plans for GitHub, LinkedIn, Google Sheets, and system summary steps.
- Select required GitHub, LinkedIn, and Google resources from API-provided connected-account context, defaults, and prior-run context.
- Preserve minimal clarification state by conversation.

Forbidden:

- Calling MCP services.
- Publishing LinkedIn posts.
- Writing Google Sheets rows.
- Mutating GitHub or any external platform.
- Enqueueing BullMQ jobs.
- Writing Saga state, artifacts, approvals, or idempotency records.
- Treating LangGraph checkpoints as Saga execution state.

## Planned Module Shape

Recreate only these planner files:

```text
apps/planner/
  main.py              FastAPI app and endpoint wiring
  models.py            Pydantic models matching shared planner/chat contracts
  graph.py             LangGraph state graph and node functions
  llm.py               Direct LangChain chain: ChatPromptTemplate | ChatOpenAI.with_structured_output(method="function_calling")
  tools.py             Tool catalog, canonical plan builders, validators
  requirements.txt     Planner dependencies
  tests/
    test_planner.py    Contract and graph behavior tests
```

Do not recreate the previous large split of `fallback.py`, `openai_provider.py`, `prompt.py`, `context.py`, `knowledge.py`, `catalog.py`, and `utils.py`.

## Runtime Topology

```text
Next.js chat
  -> NestJS API POST /chat/messages
  -> apps/planner POST /chat/route
  -> LangGraph graph
  -> LangChain ChatPromptTemplate | ChatOpenAI.with_structured_output(ModelDecision, method="function_calling")
  -> validated PlannerChatResponse
  -> NestJS API persists chat, planner audit, generated plan, Saga READY state
  -> Phase 13 approval gate
  -> BullMQ workers and MCP services
```

## Graph Flow

Use one simple graph:

```text
START
  -> classify
  -> answer | plan | clarify | unsupported
  -> validate_response
  -> END
```

Node responsibilities:

- `classify`: use LangChain structured output to choose the route.
- `answer`: return `ChatAnswer`. Sources may be empty for safe general questions and should be populated from provided knowledge for grounded user/platform questions.
- `plan`: return a canonical execution plan, or a supported canonical step subset, for current-platform actions.
- `clarify`: ask the user to select, confirm, connect, or sync missing platform resources when the API-provided context is missing or ambiguous.
- `unsupported`: reject unsupported platforms, unsupported actions, destructive requests, or requests outside current platform coverage.
- `validate_response`: validate the final response against the Pydantic planner contract before returning.

Graph state should stay small:

```text
request              latest planner request
route                answer | execution_plan | clarification | unsupported
pending_request      original action request waiting for clarification
known_context        merged API knowledge, resource context, defaults, prior runs, and clarification messages
response             validated planner response
```

Use an in-memory LangGraph checkpointer for local development. Thread IDs are derived from `userId + conversationId`. Calls without `conversationId` use ephemeral threads.

## Production-Parity Rule

The planner runtime must be the same in local development and production. Local configuration may change `OPENAI_API_KEY`, `OPENAI_BASE_URL`, `OPENAI_PLANNER_MODEL`, `OPENAI_PLANNER_TEMPERATURE`, `OPENAI_PLANNER_MAX_RETRIES`, timeouts, logging, and future checkpointer storage, but it must not change the planner into a deterministic parser or fake model implementation.

`apps/planner/llm.py` should not introduce a custom production model abstraction. It should build the LangChain runnable chain directly and let tests fake only the runnable `.invoke()` boundary. Use LangChain's `method="function_calling"` structured-output mode for the planner schema; do not rely on OpenAI `response_format=json_schema` for this Pydantic model.

Allowed:

- Fake LangChain model responses in unit and contract tests.
- Sandbox OpenAI/provider settings through env/config.
- A future persistent checkpointer configured by env.

Forbidden in product runtime:

- Deterministic fallback planning.
- Local-only model providers that return canned responses.
- Test fixtures reachable from normal HTTP endpoints.
- Planner behavior that differs by environment beyond configuration.

## Resource Resolution

The planner should not make the user manually type platform identifiers that the system can discover.

Source of resource context:

- `apps/api` builds resource context from durable connection metadata, stored defaults, prior Saga runs, platform artifacts, user preferences, and read-only platform resource catalogs.
- MCP services or background sync jobs may fetch GitHub repositories, repository default branches, Google spreadsheets, worksheets, and LinkedIn publish-capable identity metadata through authenticated read-only calls.
- The planner receives that context in the request and selects from it. The planner does not call MCP services or platform APIs to fetch resources itself.

Resolution rules:

- If there is one clear default or prior resource for the user's intent, use it in the final plan.
- If multiple resources match, return `clarification` with human-readable choices instead of asking for raw IDs.
- If no required resource is available, return `clarification` that tells the user to connect the platform, sync resources, or choose a target from the UI.
- Final execution plans still contain concrete worker inputs such as `repoOwner`, `repoName`, `branch`, `spreadsheetId`, and `worksheetName` when those are required by the worker/MCP contract. Those values are system-resolved, not normally user-entered.

## Canonical Tool Plan

The planner must emit execution plans compatible with existing workers and fixtures. The full flagship plan uses all four steps:

```text
fetch_github_context      github    get_recent_commits
generate_summary          system    generate_milestone_summary
publish_linkedin_post     linkedin  publish_post
upsert_google_sheet_row   google    upsert_milestone
```

Required behavior:

- The planner may emit supported ordered subsets for related variants:
  - GitHub read only: `fetch_github_context`
  - GitHub summary only: `fetch_github_context -> generate_summary`
  - GitHub summary plus LinkedIn: `fetch_github_context -> generate_summary -> publish_linkedin_post`
  - GitHub summary plus Google Sheets: `fetch_github_context -> generate_summary -> upsert_google_sheet_row`
  - Full flagship: `fetch_github_context -> generate_summary -> publish_linkedin_post -> upsert_google_sheet_row`
- The planner must not force unrelated platform resources. For example, a GitHub summary request should not require Google Sheet context, and a LinkedIn-only variant should not require Google Sheet context.
- Current worker execution still requires GitHub context before `generate_summary`, `publish_linkedin_post`, or `upsert_google_sheet_row`, so those variants include `fetch_github_context`.
- `fetch_github_context` has no dependencies and requires `repoOwner`, `repoName`, and `branch` in the final step input. These come from connected GitHub resource context, stored defaults, prior runs, or a selected clarification answer.
- `generate_summary` depends on `fetch_github_context`.
- `publish_linkedin_post` depends on `generate_summary` and must include `visibility: "PUBLIC"` and `approved: false`.
- LinkedIn author identity is resolved by the worker from the connected LinkedIn account; the planner should not ask the user for `authorUrn`.
- `upsert_google_sheet_row` depends on `generate_summary` and must include `projectName`, `milestone`, `sourceStepId`, and a resolved spreadsheet target when the workflow logs to a sheet.
- Use `spreadsheetId` and `worksheetName` from resource context, stored defaults, prior runs, or a selected clarification answer.
- Use deterministic idempotency placeholders such as `planner:<stepId>`; Saga persistence can later associate run-specific keys.

Do not emit API display aliases such as `fetch_github_context` as action names. Step IDs and action names are different.

Phase 16 execution contract:

- The Python planner still validates canonical current-platform subsets before returning a plan.
- The TypeScript runtime also validates the same supported subsets through `packages/shared/src/current-platform.ts` before plan persistence, approval, queueing, and worker execution.
- If the model proposes an unsupported platform/action, the planner should return `unsupported` or fail closed. If an unsupported plan still reaches the API, the API rejects it and no Saga steps or idempotency keys are created.

## HTTP Contract

Preserve these endpoints:

```http
GET /health
GET /tools/catalog
POST /chat/route
POST /plan
POST /answer
```

`POST /chat/route` is the primary API path and must return a `PlannerChatResponse` compatible with `packages/shared/src/contracts.ts`.

`POST /plan` forces the execution-plan route and should still return clarification when required execution context is missing.

`POST /answer` forces the answer route and must not create a plan.

## Error Behavior

Product runtime requires `OPENAI_API_KEY`.

Fail closed when:

- OpenAI configuration is missing.
- The provider request fails.
- Model output is malformed.
- Structured output does not validate.
- The model proposes unknown tools/actions.
- The model proposes destructive side effects.

Do not add deterministic fallback behavior. Tests should use fake LangChain model responses.

## Tests

Planner tests must cover:

- Health and tool catalog.
- `what is 4 + 5` returns `answer` with text containing `9` and no plan.
- Knowledge answer returns provided sources.
- Flagship workflow with connected-resource context returns the full canonical plan.
- GitHub summary and GitHub plus LinkedIn variants return canonical subsets and do not ask for unrelated Google resources.
- Ambiguous or missing platform resource context returns clarification with selection, connect, or sync guidance.
- Follow-up resource selection in the same conversation produces a plan.
- Unsupported platform returns unsupported.
- Destructive action returns unsupported.
- Missing OpenAI configuration fails closed.
- Malformed model output fails closed.
- The planner never calls MCP endpoints or queues jobs.

## Phase 13 Compatibility

Phase 13 full-plan approval remains API-owned.

LangGraph may later add approval interrupts, but the approval decision must be persisted by `apps/api` in Postgres before workers enqueue side-effecting jobs. Planner checkpoints remain control state only.
