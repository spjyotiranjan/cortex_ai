# Saga and Idempotency

## Goal

CORTEX AI must keep a user's professional data eventually consistent across platforms even when one service fails, times out, or rate-limits the system.

The MVP uses the Saga Pattern with retryable forward execution rather than broad rollback.

## Why Not Blind Rollback

The flagship workflow reads GitHub data, posts to LinkedIn, and logs to Google Sheets.

If LinkedIn fails, rolling back GitHub is meaningless because the GitHub step is a read. Rolling back Google Sheets can also be unsafe if a user already saw or used that row. Instead, the system records exactly what completed and retries only the failed step.

## Saga Shape

```text
fetch_github_context
  -> generate_summary
    -> publish_linkedin_post
    -> upsert_google_sheet_row
```

After summary generation, LinkedIn and Google can run independently.

## State Transitions

Phase 13 adds plan-review state before queueing side-effecting external work. LangGraph may interrupt the planner graph to request approval, but the approval decision is persisted in Postgres before any queueing occurs. Approval state is stored on `generated_plans` and mirrored into `saga_runs.context.planReview` rather than added to the current Saga status enum:

```text
PLAN_GENERATED -> WAITING_FOR_APPROVAL -> APPROVED -> QUEUED/RUNNING
```

Implemented Phase 13 behavior:

- `POST /chat/messages` creates a generated plan and a linked `READY` Saga run with `context.planReview.required=true`.
- `POST /plans/:planId/approve` persists the approving user, timestamp, exact plan version, and approval metadata before enqueueing `saga.control`.
- `POST /plans/:planId/reject` and `POST /plans/:planId/cancel` persist the decision and move the linked non-executing run to `CANCELLED`.
- `POST /runs/:runId/queue` refuses to queue an unapproved chat-generated plan.
- `McpWorkflowExecutor.ensureRunIsRunning` refuses to execute runs that still require plan approval, protecting against stale Redis jobs or manual queue insertion.

Typical successful step:

```text
PENDING -> QUEUED -> RUNNING -> COMPLETED
```

Retryable failure:

```text
RUNNING -> RETRY_SCHEDULED -> QUEUED -> RUNNING -> COMPLETED
```

Auth failure:

```text
RUNNING -> WAITING_FOR_AUTH -> QUEUED -> RUNNING -> COMPLETED
```

Terminal failure:

```text
RUNNING -> FAILED
```

## Idempotency Rules

Every side-effecting step must have a stable idempotency key.

LangGraph nodes must not create external side effects directly. If a graph node proposes a side-effecting action, it emits a validated plan or an approval/supervision recommendation. The API and worker path derives and persists the idempotency key before the worker calls an MCP service.

Recommended format:

```text
run:{runId}:step:{stepId}:action:{platformAction}
```

Examples:

```text
run:run_123:step:linkedin_publish:action:publish_post
run:run_123:step:google_sheet:action:upsert_milestone
```

## GitHub Read Idempotency

GitHub read operations are cached by run and input hash.

Cache key:

```text
github:{repoOwner}/{repoName}:{branch}:{since}:{runId}
```

Retrying downstream steps should reuse the cached GitHub artifact unless the user explicitly requests a refresh.

## Read-Only Knowledge Refreshes

Answer-only chat can use read-only platform refreshes to update the user's knowledge graph or platform snapshots. These refreshes are not Saga side effects because they do not write, publish, update, or delete external data.

Rules:

- Refreshes must be authenticated as the current user.
- Refreshes must be audited with source, freshness, and requested scope.
- Refreshes must not enqueue side-effecting worker jobs.
- If refreshed data later feeds an execution plan, that plan still needs approval before side-effecting work.

## LinkedIn Publish Idempotency

Publishing is a side effect. The worker must check whether a previous publish artifact exists for the same idempotency key before attempting another publish.

Rules:

- If an artifact exists with an external post ID, return it.
- If no artifact exists and the step is allowed to publish, call LinkedIn.
- If publish result is ambiguous after timeout, mark the step as `RETRY_SCHEDULED` and perform a reconciliation check before retrying.

Through Phase 9, the MVP used draft and simulated publish paths to prove Saga behavior. Phase 11+ product execution should use real connected-account adapters, with test doubles only in automated tests.

## Google Sheets Idempotency

Google Sheets append alone is not enough because retries can create duplicate rows.

Each milestone row should include a stable `milestoneId` or `workflowId`.

Suggested row fields:

```text
workflow_id
date
project_name
milestone
repo_url
github_summary
linkedin_status
created_by
request_metadata
updated_at
```

Upsert behavior:

1. Search for `workflow_id`.
2. If found, update that row.
3. If not found, append a new row.
4. Store the row number or range as a platform artifact.

## Run Status Rules

If all required steps complete:

```text
COMPLETED
```

If at least one step completed and another retryable step is pending:

```text
PARTIALLY_COMPLETE_RETRYING
```

If a step needs user auth:

```text
WAITING_FOR_USER
```

If a required step fails terminally:

```text
FAILED
```

## Dead-Letter Handling

A step enters dead-letter handling when:

- It reaches max attempts.
- The platform returns a terminal error.
- The worker cannot validate the task input.

Dead-lettered steps should preserve:

- Input payload.
- Last error.
- Attempt count.
- Retry history.
- Recommended recovery action.

## LangGraph Checkpoints vs Saga State

LangGraph checkpoints are useful for planner/control continuity:

- Multi-turn clarification state.
- Full-plan approval interrupt state.
- Execution supervision state.
- Conversation-local planner decisions.

They do not replace Saga state:

- `saga_runs` and `saga_steps` remain the durable execution record.
- `generated_plans` and approval records remain the durable plan-review record.
- `idempotency_keys` remain the replay-safety record.
- `platform_artifacts` remain the durable external-result record.
- `outbox_events` and `audit_logs` remain the operational history.

If LangGraph checkpoints and Saga tables disagree, Saga tables win for execution and artifact state.
