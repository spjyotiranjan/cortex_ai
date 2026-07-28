# API Contracts

This document defines the first API surface for CORTEX AI. Names and fields may evolve, but changes should remain compatible with the Saga and idempotency model.

## Status Enums

### Saga Run Status

```text
PENDING
PLANNING
PLAN_FAILED
READY
RUNNING
PARTIALLY_COMPLETE_RETRYING
WAITING_FOR_USER
COMPLETED
FAILED
CANCELLED
```

### Saga Step Status

```text
PENDING
QUEUED
RUNNING
RETRY_SCHEDULED
WAITING_FOR_AUTH
WAITING_FOR_USER
COMPLETED
FAILED
SKIPPED
```

### Platform

```text
github
linkedin
google
system
```

## REST API

### Planned Product API Direction

Phase 10 onward changes the product API from simulator-style `userId` input to Auth.js session-derived identity.

Product identity rules:

- Users can sign in with Google, GitHub, LinkedIn, or email-password.
- The durable user record is keyed by globally unique normalized primary email.
- The first successful sign-in method sets the user's primary email.
- Provider sign-in resolves by already-linked provider account first, then by verified primary email match when the provider account is not already linked.
- A signed-in user can connect a provider account with a different email; that email is stored as provider connection metadata and does not change the user's primary email.
- The same provider account, identified by platform and stable external account ID, cannot be connected to multiple CORTEX users until it is disconnected from the current user.
- Product provider connection is distinct from product sign-in. The web app first creates a signed, short-lived connect intent for the current Auth.js session user, then starts the selected provider OAuth flow. The callback consumes that intent and links the provider account to the existing user instead of switching the session to the provider email's user.
- If the selected provider account is actively connected to another CORTEX user, the connection flow redirects back to the product UI with a connection error message instead of leaving the user on an Auth.js error route.
- Provider sign-in can also create or refresh that provider's platform connection when the granted OAuth scopes include platform access.
- Email-password sign-in creates a user session without platform credentials until the user connects platforms separately.

Implemented user-scoped endpoints:

```http
GET /me
GET /me/connections
GET /me/dashboard
GET /me/runs
GET /me/artifacts
GET /me/resources
GET /me/resources/:platform
GET /me/memories
PATCH /me/memories/:memoryId
DELETE /me/memories/:memoryId
POST /me/memories/:memoryId/reindex
POST /me/memories/merge
```

Implemented Phase 15 knowledge endpoints:

```http
GET /knowledge/search
GET /knowledge/graph
GET /knowledge/entities
GET /knowledge/entities/:entityId
PATCH /knowledge/entities/:entityId
DELETE /knowledge/entities/:entityId
POST /knowledge/entities/:entityId/reindex
POST /knowledge/refresh
```

Implemented chat endpoints:

```http
GET /chat/conversations
GET /chat/conversations/:conversationId
POST /chat/messages
```

Implemented Phase 13 plan review endpoints:

```http
GET /plans/:planId
POST /plans/:planId/approve
POST /plans/:planId/reject
POST /plans/:planId/cancel
```

Planned Phase 16+ planning endpoints:

```http
POST /plans/:planId/replan
```

Contract rules:

- User identity comes from the Auth.js session, not from request body `userId`.
- API ownership checks use the session user's durable user ID derived from unique normalized primary email or an already-linked provider account.
- The web app calls the API through `/api/cortex/*`; the proxy validates Auth.js session state and forwards signed session-user headers to `apps/api`.
- From Phase 12.7 onward, API behavior must be production-parity across local, staging, and production. Environment values may change URLs, credentials, model names, OAuth apps, and test-only flags, but must not swap in alternate local product implementations.
- Product Google, GitHub, and LinkedIn sign-in/connection uses Auth.js callbacks on `apps/web` at `/api/auth/callback/<provider>`.
- `apps/api` accepts legacy explicit `userId` only for transitional direct API smoke tests where no signed session header is present.
- `POST /chat/messages` creates a conversation message and classifies it as `answer`, `execution_plan`, `clarification`, or `unsupported`.
- Answer intents retrieve from persisted prior runs, platform artifacts, user memories, knowledge graph entities, source records, platform metric snapshots, and authenticated read-only connected-platform context, then return sourced answers without enqueueing side-effecting jobs.
- The API builds planner resource context from connected account metadata, stored platform resource catalogs, user defaults, prior Saga runs, and platform artifacts so users do not manually type raw repo owners, repo names, LinkedIn author URNs, or Google spreadsheet IDs in normal product flows.
- Plan intents ask the planner for a structured plan when the message requests action. Read-only GitHub/context questions must stay answer-only unless the user also asks for a write, publish, log, or update action.
- Generated plans are persisted and linked to a Saga run in `READY` state with `context.planReview.required=true`.
- Generated plans must validate against the shared current-platform action contract before persistence. The supported execution subsets remain GitHub read, GitHub summary, GitHub summary plus LinkedIn, GitHub summary plus Google Sheets, and the full GitHub/LinkedIn/Google Sheets workflow.
- No side-effecting external platform step is enqueued from `POST /chat/messages`.
- Phase 13 plan approval is required before chat-generated runs can be queued. Approval references the exact persisted generated plan version.
- Plan approval runs connection preflight before queueing. Missing platform connections or missing scopes block approval with a structured preflight response.
- Read-only knowledge refreshes are authenticated, audited, source-labeled, and do not create Saga execution runs unless the user asks for an action workflow.
- Memory APIs expose automatically extracted memories so users can inspect, edit, disable, delete, merge, or re-index them.
- Knowledge APIs expose user-scoped graph entities, relations, source records, platform snapshots, and semantic search results. Entity controls preserve disabled/deleted user state across later automatic refreshes.
- Current-platform tool coverage is limited to GitHub, LinkedIn, and Google Sheets until later expansion phases.

Implemented `POST /chat/messages` response shape:

```json
{
  "conversationId": "conv_123",
  "messageId": "msg_456",
  "assistantMessageId": "msg_789",
  "intent": "answer",
  "answer": {
    "text": "Your latest LinkedIn update stored in CORTEX has 1,240 impressions from the last synced snapshot.",
    "sources": [
      {
        "type": "platform_snapshot",
        "id": "snap_linkedin_123",
        "platform": "linkedin",
        "freshness": "2026-07-05T10:30:00.000Z"
      }
    ]
  },
  "planId": null,
  "runId": null,
  "status": "answered",
  "clarificationQuestion": null,
  "unsupportedReason": null
}
```

Execution-plan responses use:

```json
{
  "conversationId": "conv_123",
  "messageId": "msg_456",
  "assistantMessageId": "msg_789",
  "intent": "execution_plan",
  "answer": null,
  "planId": "plan_123",
  "runId": "run_123",
  "status": "plan_generated",
  "clarificationQuestion": null,
  "unsupportedReason": null
}
```

### Plan Review

```http
GET /plans/:planId
```

Returns the user-owned generated plan, linked Saga run, and API-computed review summary.

```json
{
  "plan": {
    "id": "plan_123",
    "conversationId": "conv_123",
    "messageId": "msg_456",
    "runId": "run_123",
    "userId": "user_123",
    "version": 1,
    "status": "generated",
    "summary": "Summarize GitHub progress and publish it.",
    "model": "gpt-4.1-mini",
    "approvedAt": null,
    "approvedBy": null,
    "rejectedAt": null,
    "rejectedBy": null,
    "rejectionReason": null,
    "cancelledAt": null,
    "cancelledBy": null,
    "cancellationReason": null,
    "approvalMetadata": {},
    "plan": {
      "version": "1.0",
      "summary": "Summarize GitHub progress and publish it.",
      "steps": []
    }
  },
  "run": {},
  "review": {
    "summary": "Summarize GitHub progress and publish it.",
    "version": 1,
    "status": "generated",
    "requiredConnections": ["github", "linkedin"],
    "sideEffectingSteps": [
      {
        "id": "publish_linkedin_post",
        "platform": "linkedin",
        "action": "publish_post",
        "risk": "Publishes a professional post to the connected LinkedIn account."
      }
    ],
    "estimatedOutputs": [
      "GitHub repository context and recent commit artifact.",
      "Generated milestone summary from approved read context.",
      "LinkedIn draft and, after approval, published post artifact."
    ],
    "preflight": {
      "status": "ok",
      "checks": [
        {
          "platform": "github",
          "status": "ok",
          "connectionId": "conn_github",
          "message": "github connection is ready.",
          "requiredScopes": [],
          "missingScopes": []
        },
        {
          "platform": "linkedin",
          "status": "ok",
          "connectionId": "conn_linkedin",
          "message": "linkedin connection is ready.",
          "requiredScopes": ["w_member_social"],
          "missingScopes": []
        }
      ]
    }
  },
  "queued": null
}
```

```http
POST /plans/:planId/approve
```

Approval rules:

- Requires an Auth.js session-proxied user.
- The plan must belong to the user.
- The plan must still be in `generated` status.
- The linked run must still be in `READY` status.
- The API persists approval metadata before enqueueing `saga.control`.
- The API recomputes connection preflight before approval. If a required connection is absent, expired, or missing required scopes such as LinkedIn `w_member_social` or Google Sheets/Drive metadata scopes, approval is rejected and no worker jobs are queued.
- LinkedIn publish steps are patched with `approved: true`, `approvedPlanId`, and `approvalSource: "full_plan_review"` before execution starts.

Response shape is the same as `GET /plans/:planId`, with `plan.status: "approved"` and a non-null `queued` object.

```http
POST /plans/:planId/reject
POST /plans/:planId/cancel
```

Request body may include:

```json
{
  "reason": "I want to adjust the post before running this."
}
```

Rejection and cancellation persist the decision and move the linked non-executing run to `CANCELLED`. They do not enqueue workers.

Implemented resource-context endpoints:

```http
GET /me/resources
GET /me/resources/:platform
```

`GET /me/resources` requires the Auth.js session proxy header and returns the current user's planner resource context. The API builds it from durable `user_connections.metadata`, active read-only GitHub repository sync, prior `saga_runs.context`, and `platform_artifacts`. The API may decrypt the current user's GitHub token server-side only to call the GitHub MCP read-only repository catalog endpoint; it does not expose secrets to the planner or UI.

Use `GET /me/resources?refresh=true` to force a GitHub repository refresh through `mcp/github`. The web workspace uses this on authenticated load and after GitHub connects so the repository dropdown is populated from the connected user's real GitHub account. Without `refresh=true`, the API refreshes stale or missing GitHub repository metadata using `GITHUB_RESOURCE_SYNC_TTL_MS`.

GitHub catalog sync accepts real MCP catalog responses only. If `mcp/github` is explicitly running in mock mode and returns `source: "mock"`, the API records a `GITHUB_RESOURCE_SYNC_NOT_REAL` sync error in connection metadata and does not treat the empty mock catalog as product data.

Example:

```json
{
  "userId": "user_123",
  "generatedAt": "2026-07-07T00:00:00.000Z",
  "resources": {
    "github": {
      "connections": [],
      "repositories": [
        {
          "id": "github_repo:octocat/cortex-ai:main",
          "fullName": "octocat/cortex-ai",
          "owner": "octocat",
          "name": "cortex-ai",
          "branch": "main",
          "defaultBranch": "main",
          "title": "octocat/cortex-ai",
          "url": "https://github.com/octocat/cortex-ai",
          "isDefault": true,
          "source": "connection_metadata"
        }
      ]
    },
    "google": {
      "connections": [],
      "spreadsheets": [
        {
          "id": "google_sheet:sheet_123",
          "spreadsheetId": "sheet_123",
          "title": "Milestone tracker",
          "worksheetName": "Milestones",
          "source": "prior_run"
        }
      ]
    },
    "linkedin": {
      "connections": [],
      "identities": [
        {
          "id": "linkedin_identity:urn:li:person:abc123",
          "title": "Ada Lovelace",
          "authorUrn": "urn:li:person:abc123",
          "publishCapable": true,
          "selected": true,
          "isDefault": true,
          "source": "user_connection"
        }
      ]
    }
  },
  "defaults": {
    "github": {
      "repository": {
        "fullName": "octocat/cortex-ai",
        "owner": "octocat",
        "name": "cortex-ai",
        "branch": "main"
      }
    }
  }
}
```

`GET /me/resources/:platform` returns the same `github`, `google`, or `linkedin` slice plus that platform default. `GET /me/resources/github?refresh=true` forces GitHub repository sync before returning the slice.

Implemented Phase 14 dashboard endpoints:

```http
GET /me/dashboard
GET /me/runs
GET /me/artifacts
GET /chat/conversations
GET /chat/conversations/:conversationId
```

`GET /me/dashboard` requires the Auth.js session proxy header and returns a server-built workspace aggregate for the current user. The response includes:

- `summary`: counts for connected platforms, active runs, pending approvals, artifacts, and runs needing attention.
- `connections`: user platform connections without secrets.
- `resources`: the same planner resource context returned by `GET /me/resources`.
- `runs`: recent Saga run summaries with step counts and waiting/retry/failure counts.
- `artifacts`: recent platform artifacts joined to their owning run.
- `approvalQueue`: generated plans still in `generated` status.
- `conversations`: recent chat conversations.

Use `GET /me/dashboard?refresh=true` to force GitHub repository refresh before the aggregate is built. `GET /me/runs` and `GET /me/artifacts` expose the same user-scoped read models separately. Chat conversation endpoints return only conversations owned by the authenticated user and are used to restore the chat timeline.

### Phase 15 Memory and Knowledge

```http
GET /me/memories?status=active&limit=50
PATCH /me/memories/:memoryId
DELETE /me/memories/:memoryId
POST /me/memories/:memoryId/reindex
POST /me/memories/merge
GET /knowledge/search?query=<text>&limit=20
GET /knowledge/graph?limit=150&query=<text>&status=active
POST /knowledge/refresh
GET /knowledge/entities?status=active&limit=50
GET /knowledge/entities/:entityId
PATCH /knowledge/entities/:entityId
DELETE /knowledge/entities/:entityId
POST /knowledge/entities/:entityId/reindex
```

Memory patch request:

```json
{
  "content": "Prefer concise LinkedIn updates for CORTEX AI milestones.",
  "summary": "Concise LinkedIn milestone updates",
  "category": "preference",
  "status": "active"
}
```

Memory merge request:

```json
{
  "memoryIds": ["mem_1", "mem_2"],
  "content": "Optional corrected merged memory text."
}
```

Knowledge refresh request:

```json
{
  "limit": 40
}
```

Search response:

```json
{
  "userId": "user_123",
  "query": "What did I ship last time?",
  "results": [
    {
      "type": "memory",
      "id": "mem_123",
      "title": "Completed authentication milestone",
      "freshness": "2026-07-09T00:00:00.000Z",
      "text": "Completed workflow: Summarize authentication progress.",
      "payload": {
        "category": "milestone"
      },
      "score": 0.83
    }
  ]
}
```

Knowledge graph response:

```json
{
  "userId": "user_123",
  "generatedAt": "2026-07-09T00:00:00.000Z",
  "nodes": [
    {
      "id": "ent_run_1",
      "entityId": "ent_run_1",
      "type": "run",
      "label": "run_1",
      "summary": "Run run_1: summarize authentication progress.",
      "description": "Run run_1: summarize authentication progress.",
      "platform": "system",
      "status": "active",
      "sourceRecordId": "src_run_1",
      "sourceType": "saga_run",
      "sourceId": "run_1",
      "payload": {
        "runId": "run_1",
        "status": "COMPLETED"
      },
      "runId": "run_1",
      "updatedAt": "2026-07-09T00:00:00.000Z",
      "confidence": 1
    }
  ],
  "edges": [
    {
      "id": "rel_1",
      "source": "ent_conversation_1",
      "target": "ent_run_1",
      "type": "created_run",
      "label": "created run",
      "description": "Conversation created workflow run run_1.",
      "contextSummary": "Conversation generated run run_1 from the user's request.",
      "status": "active",
      "confidence": 0.96,
      "sourceRecordId": "src_conversation_1",
      "payload": {
        "operation": "chat_generated_execution_plan",
        "conversationId": "chat_1",
        "runId": "run_1",
        "planId": "plan_1"
      }
    }
  ],
  "stats": {
    "nodes": 1,
    "edges": 1,
    "byType": {
      "run": 1
    }
  }
}
```

Rules:

- All memory and knowledge endpoints require the Auth.js session proxy header.
- User memories, graph entities, relations, source records, platform snapshots, and embeddings are isolated by `user_id`.
- `POST /chat/messages` indexes the user and assistant conversation turns, refreshes connected resources and knowledge, retrieves vector memory plus compact deterministic graph facts for the planner, and still does not enqueue side-effecting workers for answer-only chat.
- Completed worker runs trigger a non-blocking knowledge refresh after Saga finalization.
- Embeddings use the configured LangChain OpenAI embeddings provider. If no provider key is available, source records and memories are still stored durably and retrieval falls back to recent records; no fake embeddings are generated.
- Disabling or deleting a memory or graph entity is preserved across later automatic indexing.
- `GET /knowledge/graph` returns active user-owned nodes and one-hop expanded relations by default; `limit` is bounded and chat retrieval uses a separate `KNOWLEDGE_GRAPH_CONTEXT_LIMIT` cap instead of sending the full graph to the planner.

### Create Command

```http
POST /commands
```

Request:

```json
{
  "userId": "user_demo",
  "command": "I just finished the core authentication module for CORTEX AI on GitHub. Summarize my progress, post a professional update to LinkedIn, and log the milestone in my tracking sheet.",
  "context": {
    "repoOwner": "example",
    "repoName": "cortex-ai",
    "branch": "main",
    "spreadsheetId": "sheet_demo"
  }
}
```

Response:

```json
{
  "runId": "run_123",
  "status": "READY",
  "queued": {
    "queue": "saga.control",
    "jobId": "saga-derived-job-id",
    "runId": "run_123"
  }
}
```

Phase 5-9 note: the current API uses the deterministic flagship fallback plan, stores it synchronously, and enqueues the run into BullMQ through `saga.control`. Workers own the MCP calls in the queued path.

Phase 12.7 status: this endpoint remains available as a direct smoke-test execution path for the existing workflow. The product web path uses `POST /chat/messages`, which calls the OpenAI-backed planner with API-built resource context and creates plans without enqueueing worker jobs.

Product chat resolves GitHub repositories, Google spreadsheets, and LinkedIn publish identity from connected-account context and stored resource catalogs. The direct `POST /commands` example above is a transitional smoke-test shape and does not drive the Phase 12.7+ web UX.

### Get Run

```http
GET /runs/:runId
```

Response:

```json
{
  "id": "run_123",
  "status": "PARTIALLY_COMPLETE_RETRYING",
  "command": "I just finished...",
  "plan": {},
  "steps": []
}
```

### Complete Phase 3 Mock Execution

```http
POST /runs/:runId/mock-execution
```

This is a state-only smoke endpoint for Phase 3. It moves persisted steps through `PENDING -> QUEUED -> RUNNING -> COMPLETED` and marks the run `COMPLETED`. It does not call MCP services, BullMQ, or external platform APIs.

Phase 11 status: legacy only and disabled unless `ENABLE_LEGACY_MOCK_ENDPOINTS=true`.

### Complete Phase 4 Mock MCP Execution

```http
POST /runs/:runId/mock-mcp-execution
```

This endpoint executes the flagship mock workflow against the local MCP mock services and persists artifacts into Postgres. It is a temporary mock workflow executor introduced in Phase 4 before BullMQ worker execution exists.

Phase 11 status: legacy only and disabled unless `ENABLE_LEGACY_MOCK_ENDPOINTS=true`. The primary execution path is `POST /commands` or `POST /runs/:runId/queue`, followed by the worker processing BullMQ jobs with real adapters and user-owned connections.

Successful behavior:

- GitHub step calls `mcp/github` and stores a `recent_commits` artifact.
- System summary step stores a `milestone_summary` artifact.
- LinkedIn step calls `mcp/linkedin`, stores `linkedin_draft` and `linkedin_post` artifacts, and completes.
- Google step calls `mcp/google`, stores one `sheet_row` artifact, and completes.
- The run becomes `COMPLETED`.

LinkedIn retryable failure behavior:

- LinkedIn step becomes `RETRY_SCHEDULED`.
- Run becomes `PARTIALLY_COMPLETE_RETRYING`.
- Completed GitHub, summary, and Google steps are not re-run on the next call.

LinkedIn auth failure behavior:

- LinkedIn step becomes `WAITING_FOR_AUTH`.
- Run becomes `WAITING_FOR_USER`.
- Google still logs the milestone with `linkedinStatus` set to the auth-required state.

### Subscribe to Run Events

```http
GET /runs/:runId/events
```

Use Server-Sent Events for the MVP. Phase 6 streams existing and newly inserted Postgres `outbox_events` for the requested run. The UI also polls `GET /runs/:runId` so every visual state is based on durable Saga state.

Example event:

```json
{
  "id": "42",
  "type": "step.retry_scheduled",
  "runId": "run_123",
  "stepId": "step_linkedin_publish",
  "timestamp": "2026-07-02T00:00:00.000Z",
  "payload": {
    "attempt": 2,
    "nextRetryAt": "2026-07-02T00:02:00.000Z",
    "reason": "rate_limit"
  }
}
```

### Queue Run

```http
POST /runs/:runId/queue
```

Enqueues an existing persisted run into the `saga.control` queue.

Response:

```json
{
  "queue": "saga.control",
  "jobId": "saga-derived-job-id",
  "runId": "run_123"
}
```

### Retry Step

```http
POST /runs/:runId/steps/:stepId/retry
```

Response:

```json
{
  "runId": "run_123",
  "stepId": "step_linkedin_publish",
  "status": "QUEUED",
  "queue": "linkedin.publish",
  "jobId": "step-derived-job-id"
}
```

Retry is allowed for steps in `RETRY_SCHEDULED`, `WAITING_FOR_AUTH`, `WAITING_FOR_USER`, or `QUEUED`. The worker transitions the run back to `RUNNING` when it processes the job.

### Approve Step

```http
POST /runs/:runId/steps/:stepId/approve
```

Currently supported for `publish_linkedin_post`. The API persists `approved: true` into the Saga step input and enqueues a manual retry. This is the explicit approval gate for real LinkedIn publishing.

Response:

```json
{
  "runId": "run_123",
  "stepId": "publish_linkedin_post",
  "status": "QUEUED",
  "queue": "linkedin.publish",
  "jobId": "step_123"
}
```

### Legacy Simulate Failure

```http
GET /simulate/failure
```

Phase 11 status: disabled unless `ENABLE_LEGACY_MOCK_ENDPOINTS=true`. This endpoint is not part of the product UI path.

Response:

```json
{
  "platform": "linkedin",
  "mode": "none",
  "enabled": false,
  "failNextOnly": false
}
```

```http
POST /simulate/failure
```

Request:

```json
{
  "platform": "linkedin",
  "mode": "rate_limit",
  "enabled": true,
  "failNextOnly": true
}
```

Response:

```json
{
  "platform": "linkedin",
  "mode": "rate_limit",
  "enabled": true,
  "failNextOnly": true
}
```

Historical Phase 6 behavior supported LinkedIn mock failures only. When explicitly enabled for legacy/local tests, the API proxies this request to the LinkedIn MCP mock service instead of letting the UI talk directly to MCP internals. The LinkedIn MCP `/mock/failures` route also requires `ENABLE_MCP_MOCK_ENDPOINTS=true`.

## Planner Contract

The planner returns structured chat routing responses and execution plans. The API must validate planner responses before storing generated plans or creating Saga state.

Phase 12+ planner behavior:

- The Phase 12.6 planner rebuild must use a LangGraph graph behind its HTTP endpoints.
- The planner must use LangChain `ChatOpenAI` as the first OpenAI-backed provider adapter.
- The planner keeps user-scoped, conversation-scoped graph state by `userId + conversationId`, including pending clarification context.
- Planner calls without `conversationId` use ephemeral graph threads and do not preserve state across calls.
- Planner input includes the authenticated user, conversation context, connected-platform availability, retrieved memory snippets, knowledge graph context, prior run summaries, and the current-platform tool catalog.
- Planner input should also include connected-platform resource context: candidate GitHub repositories and default branches, candidate Google spreadsheets and worksheets, LinkedIn publish-capable identity metadata, user-selected/default resources, and relevant prior-run targets.
- Planner output must be valid structured JSON that matches shared schemas.
- Execution-plan output must use only supported current-platform tool actions and required inputs before it can return to the API.
- The planner may apply safe deterministic defaults for known actions before validation: LinkedIn `visibility` defaults to `PUBLIC`, LinkedIn `approved` is forced to `false`, GitHub `branch` defaults to `main`, and Google milestone fields may use request context or product defaults.
- The planner should resolve required step inputs from API-provided resource context before asking the user. Clarification should be selection-oriented when multiple resources are possible and should ask the user to connect or sync a platform when no usable resource exists.
- Final execution plans still include concrete worker inputs such as `repoOwner`, `repoName`, `branch`, `spreadsheetId`, and `worksheetName` when needed, but those values are system-resolved rather than manually typed in normal product flows.
- General safe answer-only requests may return source-less answers. User/platform/history answers should include sources when the API provides knowledge context.
- The planner may return an unsupported-request response instead of a plan.
- Missing OpenAI configuration, provider failures, malformed provider JSON, unsupported provider-generated tool actions, or under-specified provider-generated tool actions fail closed with explicit planner errors by default.
- Deterministic fallback must not be part of product runtime or planner contract tests. Tests should use fake LangChain model responses.
- The API should surface planner 5xx/provider failures as service-unavailable responses, not as user bad-request validation errors.
- The API stores a generated plan for user approval before execution and does not enqueue worker jobs from chat in Phase 12.
- LangGraph checkpoints are planner/control state only. They are not the source of truth for Saga execution, approval records, artifacts, or idempotency.

Required planner compatibility endpoints:

```http
GET /tools/catalog
POST /chat/route
POST /plan
POST /answer
```

Planner graph behavior:

- `POST /chat/route` invokes the LangGraph planner graph.
- The graph thread ID is derived from `userId + conversationId` when provided.
- If a workflow request needs clarification, the graph can store the pending action request.
- A follow-up message in the same conversation can choose or confirm a platform resource and produce an execution plan.
- Planner audit metadata includes `langGraph`, `langGraphThreadId`, `langGraphCheckpoint`, and `langGraphRoute`.

Canonical execution-plan step IDs and action names:

```text
fetch_github_context      github    get_recent_commits
generate_summary          system    generate_milestone_summary
publish_linkedin_post     linkedin  publish_post
upsert_google_sheet_row   google    upsert_milestone
```

The planner may return supported ordered subsets of those steps for related variants:

```text
fetch_github_context
fetch_github_context -> generate_summary
fetch_github_context -> generate_summary -> publish_linkedin_post
fetch_github_context -> generate_summary -> upsert_google_sheet_row
fetch_github_context -> generate_summary -> publish_linkedin_post -> upsert_google_sheet_row
```

The API must not assume every generated plan contains all four flagship steps. It should validate dependencies and side-effect approval state against the returned plan version.

Planned graph/approval endpoints:

```http
GET /planner/threads/:threadId
POST /plans/:planId/approve
POST /plans/:planId/reject
POST /plans/:planId/replan
```

Phase 13 may keep approval endpoints in `apps/api` only, with `apps/api` resuming or updating planner graph state after it persists the approval decision. The planner must not be the component that directly enqueues worker jobs.

Planner chat response shape:

```json
{
  "intent": "execution_plan",
  "confidence": 0.86,
  "answer": null,
  "plan": {
    "version": "1.0",
    "summary": "Launch and sync a completed CORTEX AI milestone.",
    "steps": []
  },
  "clarificationQuestion": null,
  "unsupportedReason": null,
  "audit": {
    "provider": "openai",
    "model": "gpt-4.1-mini",
    "status": "ok",
    "promptHash": "abc123",
    "rejectionReason": null,
    "metadata": {}
  }
}
```

```json
{
  "version": "1.0",
  "summary": "Launch and sync a completed CORTEX AI milestone.",
  "steps": [
    {
      "id": "fetch_github_context",
      "platform": "github",
      "action": "get_recent_commits",
      "dependsOn": [],
      "input": {
        "repoOwner": "example",
        "repoName": "cortex-ai",
        "branch": "main"
      },
      "retryPolicy": {
        "maxAttempts": 3,
        "backoff": "exponential",
        "baseDelayMs": 30000
      },
      "idempotencyKey": "run_123:github:get_recent_commits"
    }
  ]
}
```

## Worker Result Contract

```json
{
  "stepId": "step_google_sheet",
  "status": "COMPLETED",
  "output": {
    "artifactType": "sheet_row",
    "externalId": "row_42",
    "url": "https://docs.google.com/spreadsheets/d/example"
  }
}
```

## GitHub MCP Contract

### List Repositories

```http
GET http://localhost:5101/tools/list-repositories
Authorization: Bearer <user_github_access_token>
```

Returns a read-only catalog of repositories available to the connected GitHub account. The MCP service paginates GitHub `/user/repos` and returns visible repositories up to `GITHUB_REPOSITORY_LIST_LIMIT`, which defaults to 100 and is capped at 500. The API uses this to update `user_connections.metadata.repositories` before building planner resource context.

```json
{
  "repositories": [
    {
      "id": "123456",
      "fullName": "octocat/cortex-ai",
      "owner": "octocat",
      "name": "cortex-ai",
      "defaultBranch": "main",
      "private": false,
      "visibility": "public",
      "url": "https://github.com/octocat/cortex-ai",
      "description": "Connected repository",
      "pushedAt": "2026-07-07T00:00:00.000Z"
    }
  ],
  "source": "github",
  "refreshedAt": "2026-07-07T00:00:00.000Z",
  "rateLimit": {
    "limit": 5000,
    "remaining": 4999,
    "used": 1,
    "resetAt": "2026-07-07T01:00:00.000Z",
    "resource": "core"
  }
}
```

### Get Recent Commits

```http
POST http://localhost:5101/tools/get-recent-commits
```

Request:

```json
{
  "repoOwner": "example",
  "repoName": "cortex-ai",
  "branch": "main",
  "since": "2026-07-01T00:00:00.000Z",
  "runId": "run_123"
}
```

Response:

```json
{
  "repoUrl": "https://github.com/example/cortex-ai",
  "branch": "main",
  "cacheKey": "github:real:example/cortex-ai:main:latest:run_123",
  "source": "github",
  "repository": {
    "fullName": "example/cortex-ai",
    "defaultBranch": "main",
    "description": "Reliable workflow orchestration",
    "private": false,
    "visibility": "public",
    "stargazersCount": 12,
    "forksCount": 2,
    "openIssuesCount": 1,
    "pushedAt": "2026-07-02T12:00:00.000Z",
    "homepageUrl": null
  },
  "commits": [
    {
      "sha": "1234567890abcdef",
      "message": "Complete real GitHub adapter",
      "authorName": "Ada Lovelace",
      "authorLogin": "ada",
      "authoredAt": "2026-07-02T12:30:00.000Z",
      "url": "https://github.com/example/cortex-ai/commit/1234567890abcdef"
    }
  ],
  "summaryHints": [
    "example/cortex-ai has 1 recent commit on main.",
    "Latest commit: Complete real GitHub adapter."
  ],
  "rateLimit": {
    "limit": 5000,
    "remaining": 4998,
    "used": 2,
    "resetAt": "2026-07-02T13:00:00.000Z",
    "resource": "core"
  }
}
```

Phase 11 note: real mode is the default for product runtime. Explicit mock mode returns the same shape with `source: "mock"` only when `GITHUB_INTEGRATION_MODE=mock`; the worker and API continue using the same Saga step and MCP endpoint.

The `GITHUB_TOKEN` environment path is for isolated adapter smoke tests only. Product GitHub calls should use a user-owned connection resolved from the authenticated Saga user, including normal product-path local runs.

Phase 16 note: `mcp/github` can bridge the CORTEX `POST /tools/get-recent-commits` contract to GitHub's ready-made upstream MCP server by setting `GITHUB_MCP_PROVIDER=official`. The upstream tool currently used for this bridge is `list_commits`; the service maps the upstream MCP tool result back into the CORTEX `GitHubRecentCommitsResponse` shape so the API, worker, Saga state, and UI do not depend on raw upstream MCP schemas. Repository catalog sync continues to use the CORTEX GitHub adapter until an upstream MCP path can provide the same authenticated account catalog semantics.

## User Connection API

Phase 7.5 added direct API user-owned platform connection endpoints. Phase 10 product sign-in and provider connection now use Auth.js provider callbacks in `apps/web`; the API OAuth start/callback endpoints below remain available for transitional direct API smoke tests.

### List Connections

```http
GET /connections
```

Query:

```text
userId=user_demo
platform=github
```

Response:

```json
{
  "userId": "user_demo",
  "connections": [
    {
      "id": "conn_123",
      "userId": "user_demo",
      "platform": "github",
      "status": "connected",
      "externalAccountId": "123456",
      "externalAccountLogin": "octocat",
      "scopes": ["repo", "read:user"],
      "tokenExpiresAt": null,
      "metadata": {},
      "createdAt": "2026-07-05T00:00:00.000Z",
      "updatedAt": "2026-07-05T00:00:00.000Z"
    }
  ]
}
```

### Start GitHub OAuth

```http
POST /connections/github/oauth/start
```

Legacy direct API flow. The product UI should use Auth.js `signIn("github")` through `apps/web`.

Request:

```json
{
  "userId": "user_demo",
  "redirectAfter": "http://localhost:3000/"
}
```

Response:

```json
{
  "platform": "github",
  "userId": "user_demo",
  "authorizationUrl": "https://github.com/login/oauth/authorize?...",
  "state": "state_123",
  "expiresAt": "2026-07-05T00:10:00.000Z"
}
```

### GitHub OAuth Callback

```http
GET /connections/github/oauth/callback
```

GitHub redirects to this endpoint with `code` and `state` only for the legacy direct API flow. The API consumes the OAuth state, exchanges the code for an access token, looks up the GitHub user, encrypts the token, stores the connection, and redirects back to the simulator.

Successful callbacks redirect to the simulator with generic connection query fields:

```text
?connectionPlatform=github&connectionStatus=connected&userId=user_demo&connectionId=conn_123
```

### Start Google OAuth

```http
POST /connections/google/oauth/start
```

Legacy direct API flow. The product UI should use Auth.js `signIn("google")` through `apps/web`.

Request:

```json
{
  "userId": "user_demo",
  "redirectAfter": "http://localhost:3000/"
}
```

Response:

```json
{
  "platform": "google",
  "userId": "user_demo",
  "authorizationUrl": "https://accounts.google.com/o/oauth2/v2/auth?...",
  "state": "state_123",
  "expiresAt": "2026-07-05T00:10:00.000Z"
}
```

### Google OAuth Callback

```http
GET /connections/google/oauth/callback
```

Google redirects to this endpoint with `code` and `state` only for the legacy direct API flow. The API consumes the OAuth state, exchanges the code for access and refresh tokens, looks up the Google user, encrypts token material, stores the connection, and redirects back to the simulator.

Successful callbacks redirect to the simulator with generic connection query fields:

```text
?connectionPlatform=google&connectionStatus=connected&userId=user_demo&connectionId=conn_123
```

### Start LinkedIn OAuth

```http
POST /connections/linkedin/oauth/start
```

Legacy direct API flow. The product UI should use Auth.js `signIn("linkedin")` through `apps/web`.

Request:

```json
{
  "userId": "user_demo",
  "redirectAfter": "http://localhost:3000/"
}
```

Response:

```json
{
  "platform": "linkedin",
  "userId": "user_demo",
  "authorizationUrl": "https://www.linkedin.com/oauth/v2/authorization?...",
  "state": "state_123",
  "expiresAt": "2026-07-05T00:10:00.000Z"
}
```

### LinkedIn OAuth Callback

```http
GET /connections/linkedin/oauth/callback
```

LinkedIn redirects to this endpoint with `code` and `state` only for the legacy direct API flow. The API consumes the OAuth state, exchanges the code for access token material, looks up the LinkedIn user through OIDC userinfo, encrypts token material, stores the connection, and redirects back to the simulator.

Successful callbacks redirect to the simulator with generic connection query fields:

```text
?connectionPlatform=linkedin&connectionStatus=connected&userId=user_demo&connectionId=conn_123
```

### Connection Health

```http
GET /connections/:connectionId/health?userId=user_demo
```

### Revoke Connection

```http
DELETE /connections/:connectionId?userId=user_demo
```

Connection endpoints store connection metadata per user, keep token material encrypted with `CONNECTION_TOKEN_ENCRYPTION_KEY`, and expose recoverable auth states to the Saga runtime.

## LinkedIn MCP Contract

### Draft Post

```http
POST http://localhost:5102/tools/draft-post
```

Request:

```json
{
  "runId": "run_123",
  "summary": "Authentication work completed.",
  "repoUrl": "https://github.com/example/cortex-ai",
  "visibility": "PUBLIC"
}
```

Response:

```json
{
  "draftId": "draft_123",
  "runId": "run_123",
  "postText": "Authentication work completed.",
  "visibility": "PUBLIC",
  "status": "draft",
  "createdAt": "2026-07-05T00:00:00.000Z"
}
```

Draft mode is safe and has no LinkedIn side effect.

### Publish Post

```http
POST http://localhost:5102/tools/publish-post
```

Request:

```json
{
  "runId": "run_123",
  "idempotencyKey": "run:run_123:step:publish_linkedin_post:action:publish_post",
  "draftId": "draft_123",
  "visibility": "PUBLIC",
  "approved": true,
  "authorUrn": "urn:li:person:abc123"
}
```

Response:

```json
{
  "postId": "urn:li:share:123",
  "runId": "run_123",
  "idempotencyKey": "run:run_123:step:publish_linkedin_post:action:publish_post",
  "postText": "Authentication work completed.",
  "visibility": "PUBLIC",
  "status": "published",
  "url": "https://www.linkedin.com/feed/update/urn:li:share:123",
  "createdAt": "2026-07-05T00:00:00.000Z",
  "replayed": false,
  "source": "linkedin"
}
```

Phase 11 note: real mode is the default for product runtime. Explicit mock mode ignores `approved` and returns `source: "mock"` only when `LINKEDIN_INTEGRATION_MODE=mock`. Real mode requires `approved: true`, a LinkedIn access token through `Authorization: Bearer <token>` or local smoke-test env, and an author URN. Missing approval returns `LINKEDIN_APPROVAL_REQUIRED` with `failureMode: "auth_required"`.

## Google MCP Contract

### Upsert Milestone

```http
POST http://localhost:5103/tools/upsert-milestone
```

Request:

```json
{
  "workflowId": "run_123",
  "spreadsheetId": "1abc...",
  "spreadsheetTitle": "CORTEX Milestones",
  "worksheetName": "Milestones",
  "projectName": "CORTEX AI",
  "milestone": "Core authentication module complete",
  "repoUrl": "https://github.com/example/cortex-ai",
  "githubSummary": "Authentication work completed.",
  "linkedinStatus": "published",
  "createdBy": "user_demo",
  "planValues": {
    "Requested sheet note": "Write this visible cell",
    "Commit count": 4
  },
  "requestMetadata": {
    "command": "Log the authentication milestone",
    "planStepInput": {
      "spreadsheetId": "1abc...",
      "worksheetName": "Milestones"
    }
  }
}
```

`spreadsheetId` is preferred when known. If only `spreadsheetTitle` is supplied, the Google MCP searches Drive for an exact spreadsheet-name match and reuses it before creating a new spreadsheet. If multiple exact matches exist, the request fails as ambiguous so the user can select a specific spreadsheet. That lookup requires the connected Google account to include `https://www.googleapis.com/auth/drive.metadata.readonly`.

`planValues` contains the visible row values requested by the approved plan. The adapter preserves the first ten milestone/audit columns for idempotency and appends missing `planValues` columns to the right of `updated_at`, using normalized header names such as `requested_sheet_note` and `commit_count`. `requestMetadata` is for audit/debug context and should not be the only place where plan-requested sheet content is stored.

Response:

```json
{
  "workflowId": "run_123",
  "action": "updated",
  "rowNumber": 2,
  "range": "'Milestones'!A2:J2",
  "spreadsheetId": "1abc...",
  "url": "https://docs.google.com/spreadsheets/d/1abc.../edit",
  "source": "google",
  "row": {
    "workflowId": "run_123",
    "date": "2026-07-05",
    "projectName": "CORTEX AI",
    "milestone": "Core authentication module complete",
    "repoUrl": "https://github.com/example/cortex-ai",
    "githubSummary": "Authentication work completed.",
    "linkedinStatus": "published",
    "createdBy": "user_demo",
    "planValues": {
      "Requested sheet note": "Write this visible cell",
      "Commit count": 4
    },
    "requestMetadata": {
      "command": "Log the authentication milestone",
      "planStepInput": {
        "spreadsheetId": "1abc...",
        "worksheetName": "Milestones"
      }
    },
    "updatedAt": "2026-07-05T00:00:00.000Z"
  }
}
```

Phase 11 note: real mode is the default for product runtime. Explicit mock mode returns the same shape with `source: "mock"` only when `GOOGLE_INTEGRATION_MODE=mock`; the worker forwards the user's connected Google token to the MCP service. The adapter reads the worksheet, searches column A for `workflowId`, updates that row if found, and appends only if no matching row exists.

## Error Contract

```json
{
  "code": "LINKEDIN_RATE_LIMIT",
  "failureMode": "retryable",
  "message": "LinkedIn rate limit reached.",
  "retryAfterMs": 120000,
  "raw": {}
}
```
