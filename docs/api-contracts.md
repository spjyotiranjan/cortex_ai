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

Phase 5 note: the current API uses the deterministic flagship fallback plan, stores it synchronously, and enqueues the run into BullMQ through `saga.control`. Workers own the MCP calls in the queued path.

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

### Complete Phase 4 Mock MCP Execution

```http
POST /runs/:runId/mock-mcp-execution
```

This endpoint executes the flagship mock workflow against the local MCP mock services and persists artifacts into Postgres. It is a temporary mock workflow executor introduced in Phase 4 before BullMQ worker execution exists.

Phase 5 note: keep this endpoint for direct smoke testing only. The primary execution path is `POST /commands` or `POST /runs/:runId/queue`, followed by the worker processing BullMQ jobs.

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

### Simulate Failure

```http
GET /simulate/failure
```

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

Phase 6 supports LinkedIn mock failures only. The API proxies this request to the LinkedIn MCP mock service instead of letting the UI talk directly to MCP internals.

## Planner Contract

The planner returns an execution plan. The API must validate this response before storing or enqueueing anything.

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

Phase 7 note: mock mode returns the same shape with `source: "mock"`. Real mode is enabled with `GITHUB_INTEGRATION_MODE=real`; the worker and API continue using the same Saga step and MCP endpoint.

The `GITHUB_TOKEN` environment path is for local developer smoke tests only. Production real GitHub calls should use a user-owned connection resolved from `userId` once the User Connections/OAuth foundation is implemented.

## User Connection API

Phase 7.5 adds user-owned platform connections before real integrations are used in production workflows.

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

GitHub redirects to this endpoint with `code` and `state`. The API consumes the OAuth state, exchanges the code for an access token, looks up the GitHub user, encrypts the token, stores the connection, and redirects back to the simulator.

Successful callbacks redirect to the simulator with generic connection query fields:

```text
?connectionPlatform=github&connectionStatus=connected&userId=user_demo&connectionId=conn_123
```

### Start Google OAuth

```http
POST /connections/google/oauth/start
```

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

Google redirects to this endpoint with `code` and `state`. The API consumes the OAuth state, exchanges the code for access and refresh tokens, looks up the Google user, encrypts token material, stores the connection, and redirects back to the simulator.

Successful callbacks redirect to the simulator with generic connection query fields:

```text
?connectionPlatform=google&connectionStatus=connected&userId=user_demo&connectionId=conn_123
```

### Start LinkedIn OAuth

```http
POST /connections/linkedin/oauth/start
```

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

LinkedIn redirects to this endpoint with `code` and `state`. The API consumes the OAuth state, exchanges the code for access token material, looks up the LinkedIn user through OIDC userinfo, encrypts token material, stores the connection, and redirects back to the simulator.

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

Mock mode ignores `approved` and returns `source: "mock"` for credential-free local testing. Real mode requires `approved: true`, a LinkedIn access token through `Authorization: Bearer <token>` or local smoke-test env, and an author URN. Missing approval returns `LINKEDIN_APPROVAL_REQUIRED` with `failureMode: "auth_required"`.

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

Phase 8 note: mock mode returns the same shape with `source: "mock"`. Real mode is enabled with `GOOGLE_INTEGRATION_MODE=real`; the worker forwards the user's connected Google token to the MCP service. The adapter reads the worksheet, searches column A for `workflowId`, updates that row if found, and appends only if no matching row exists.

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
