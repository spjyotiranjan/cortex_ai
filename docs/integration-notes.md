# Integration Notes

## Strategy

Integrations should be built in this order:

1. Mock adapters.
2. Real GitHub read integration.
3. Real Google Sheets upsert integration.
4. LinkedIn draft mode.
5. LinkedIn publish mode with explicit approval.

This order keeps the reliability layer testable before OAuth and platform approval complexity enters the project.

## GitHub

Initial capabilities:

- Fetch repository metadata.
- Fetch recent commits.
- Build repository and commit URLs.
- Expose rate-limit details when available.

Inputs:

```json
{
  "repoOwner": "example",
  "repoName": "cortex-ai",
  "branch": "main",
  "since": "2026-07-01T00:00:00.000Z"
}
```

Outputs:

```json
{
  "repoUrl": "https://github.com/example/cortex-ai",
  "commits": [],
  "summaryHints": []
}
```

Phase 4 mock endpoint:

```http
POST http://localhost:5101/tools/get-recent-commits
```

The mock response includes deterministic commits, a repository URL, summary hints, and a cache key.

The Phase 4 mock MCP execution path persists the GitHub response as a `recent_commits` platform artifact keyed by the mock cache key.

Phase 5 worker path:

- `github.read` calls the same mock MCP endpoint.
- The completed GitHub artifact is reused by downstream retries through the persisted step output.

## Google Sheets

Initial capability:

- Upsert a milestone row by stable `workflow_id`.

Important behavior:

- Do not use append blindly on retry.
- Search for existing `workflow_id` before writing.
- Store row number or range as a platform artifact.

Suggested columns:

```text
workflow_id
date
project_name
milestone
repo_url
github_summary
linkedin_status
created_by
updated_at
```

Phase 4 mock endpoint:

```http
POST http://localhost:5103/tools/upsert-milestone
```

The mock service stores rows in memory and upserts by `workflowId`. Repeating the same `workflowId` updates the existing row instead of appending a duplicate.

The Phase 4 mock MCP execution path persists the Google response as a `sheet_row` platform artifact keyed by workflow ID. Re-running an incomplete Saga skips already completed Google work and does not create another artifact row.

Phase 5 worker path:

- `google.sheet` calls the same mock MCP endpoint.
- Google logging waits until LinkedIn has reached a stable status (`published`, retryable, auth-required, failed, or skipped) so the row does not record a premature `pending` value.
- Retry jobs do not re-run a completed Google step, so the durable artifact remains single-row per workflow.

## LinkedIn

Initial capabilities:

- Generate professional post text.
- Save a draft in mock mode.
- Simulate publish success.
- Simulate rate-limit, timeout, and auth errors.

Phase 4 mock endpoints:

```http
POST http://localhost:5102/tools/draft-post
POST http://localhost:5102/tools/publish-post
POST http://localhost:5102/mock/failures
GET http://localhost:5102/mock/failures
POST http://localhost:5102/mock/reset
```

The mock publish endpoint is idempotent by `idempotencyKey`. Failure simulation supports `rate_limit`, `timeout`, `auth_required`, and `terminal`.

The Phase 4 mock MCP execution path stores LinkedIn drafts as `linkedin_draft` artifacts and successful mock publishes as `linkedin_post` artifacts. Retryable failures move the LinkedIn Saga step to `RETRY_SCHEDULED`; auth failures move it to `WAITING_FOR_AUTH`.

Phase 5 worker path:

- `linkedin.publish` calls the same mock MCP endpoints.
- Retryable failures schedule a BullMQ delayed retry job derived from the step idempotency key.
- When max attempts are reached, the step moves to `FAILED` with dead-letter metadata in the persisted error payload.

Production behavior:

- Default to draft mode.
- Require explicit approval before publishing.
- Store external post ID after successful publish.
- Reconcile ambiguous publish attempts before retrying.

## OAuth and Secrets

Do not commit real tokens.

Expected secret categories:

- GitHub app or personal access token for development.
- Google OAuth client credentials.
- LinkedIn OAuth client credentials.
- Session/JWT secret for the local app.

## Mock Mode

Mock mode should still use:

- Real Saga state transitions.
- Real worker queues.
- Real idempotency records.
- Real event streaming.

Only platform API calls should be mocked.
