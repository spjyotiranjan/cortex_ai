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
