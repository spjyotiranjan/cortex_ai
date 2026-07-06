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

Planned user-scoped endpoints:

```http
GET /me
GET /me/connections
GET /me/runs
GET /me/memories
PATCH /me/memories/:memoryId
DELETE /me/memories/:memoryId
```

Planned chat and planning endpoints:

```http
POST /chat/messages
GET /chat/conversations/:conversationId
GET /knowledge/search
GET /knowledge/entities
GET /knowledge/entities/:entityId
POST /knowledge/refresh
GET /plans/:planId
POST /plans/:planId/approve
POST /plans/:planId/reject
POST /plans/:planId/replan
```

Contract rules:

- User identity comes from the Auth.js session, not from request body `userId`.
- API ownership checks use the session user's durable user ID derived from unique normalized primary email or an already-linked provider account.
- The web app calls the API through `/api/cortex/*`; the proxy validates Auth.js session state and forwards signed session-user headers to `apps/api`.
- Product Google, GitHub, and LinkedIn sign-in/connection uses Auth.js callbacks on `apps/web` at `/api/auth/callback/<provider>`.
- `apps/api` accepts legacy explicit `userId` only for transitional direct API smoke tests where no signed session header is present.
- `POST /chat/messages` creates a conversation message and classifies it as `answer`, `plan`, `clarification`, or `unsupported`.
- Answer intents retrieve from the user's knowledge graph, memories, prior runs, artifacts, and read-only connected-platform snapshots, then return sourced answers without enqueueing side-effecting jobs.
- Plan intents ask the planner for a structured plan when the message requests action.
- Generated plans are persisted as versioned plan records.
- No side-effecting external platform step is enqueued until `POST /plans/:planId/approve` approves the exact plan version.
- Read-only knowledge refreshes are authenticated, audited, source-labeled, and do not create Saga execution runs unless the user asks for an action workflow.
- Memory APIs expose automatically extracted memories so users can inspect, edit, disable, or delete them.
- Knowledge APIs expose user-scoped graph entities, relations, source records, platform snapshots, and semantic search results.
- Current-platform tool coverage is limited to GitHub, LinkedIn, and Google Sheets until later expansion phases.

Planned `POST /chat/messages` response shape:

```json
{
  "conversationId": "conv_123",
  "messageId": "msg_456",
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
  "planId": null
}
```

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

Phase 12+ direction: this endpoint should be replaced or wrapped by chat/planning APIs that call the OpenAI-backed planner and require full-plan approval before side-effecting execution.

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

The planner returns an execution plan. The API must validate this response before storing or enqueueing anything.

Phase 12+ planner behavior:

- The planner uses an OpenAI-backed provider adapter first.
- Planner input includes the authenticated user, conversation context, connected-platform availability, retrieved memory snippets, knowledge graph context, prior run summaries, and the current-platform tool catalog.
- Planner output must be valid structured JSON that matches shared schemas.
- The planner may return an unsupported-request response instead of a plan.
- The API stores a generated plan for user approval before execution.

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

The `GITHUB_TOKEN` environment path is for local developer smoke tests only. Product GitHub calls should use a user-owned connection resolved from the authenticated Saga user.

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
  "worksheetName": "Milestones",
  "projectName": "CORTEX AI",
  "milestone": "Core authentication module complete",
  "repoUrl": "https://github.com/example/cortex-ai",
  "githubSummary": "Authentication work completed.",
  "linkedinStatus": "published",
  "createdBy": "user_demo"
}
```

Response:

```json
{
  "workflowId": "run_123",
  "action": "updated",
  "rowNumber": 2,
  "range": "'Milestones'!A2:I2",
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
