# Integration Notes

## Strategy

Historical integration order through Phase 9:

1. Mock adapters.
2. Real GitHub read integration.
3. Real Google Sheets upsert integration.
4. LinkedIn draft mode.
5. LinkedIn publish mode with explicit approval.

This order proved the reliability layer before OAuth and platform approval complexity entered the project.

Phase 10+ integration direction:

- Do not add new runtime mocks to product phases.
- Replace existing mock-first product paths with real connected-account execution.
- Keep external-service fakes only inside automated tests and contract tests.
- Generalize only the current platforms first: GitHub, LinkedIn, and Google Sheets.
- Add wider platform coverage later after auth, approval, LLM planning, memory, and current-platform generalization are stable.

LLM and memory integrations:

- The planner uses an OpenAI-backed provider adapter first.
- Embedding generation uses the same provider boundary for pgvector memory.
- Execution planner output remains structured JSON only. Answer synthesis returns sourced answers from retrieved context. The planner must not call tools or platform APIs directly.
- Retrieved user memory and knowledge graph context can inform planning but cannot bypass approval or connection checks.
- Answer-only chat uses retrieved memories, prior runs, artifacts, platform snapshots, and source records to answer questions without creating side-effecting execution jobs.

## Connected Platform Knowledge and Q&A

Chat is a knowledge interface as well as an execution interface.

Supported answer sources should include:

- Completed Saga runs, steps, artifacts, summaries, and audit events.
- User memories and graph entities extracted from conversations and prior workflows.
- Read-only platform snapshots from connected GitHub, Google, and LinkedIn accounts.
- Platform metrics where the connected account and granted scopes make those metrics available.

Rules:

- Each answer should include source references and freshness metadata.
- If a question needs data that has not been synced, the system may perform an authenticated read-only refresh through the appropriate MCP boundary.
- Read-only refreshes must be audited and associated with the authenticated user.
- Writes, publishes, updates, and other side-effecting actions still require an approved plan.
- If a platform does not expose a requested metric through available APIs or scopes, the assistant should say that clearly rather than inventing data.

## User-Owned Connections

CORTEX AI is a multi-user product. Production integrations must use user-owned connected accounts, not a single process-level token.

Local developer tokens are allowed only for smoke testing real adapters before the OAuth foundation exists. They should not be used as the authorization model for real user workflows.

Expected production model:

- Users can sign in through Google, GitHub, LinkedIn, or email-password.
- Google, GitHub, and LinkedIn sign-in flows request consent only for the selected provider.
- When a provider sign-in grants platform scopes, that same OAuth flow creates or refreshes the user's connection for that provider.
- Email-password sign-in creates the CORTEX account but no platform connection until the user connects one from account settings.
- Users can also connect or reconnect each platform from account settings.
- A normalized verified primary email is unique across CORTEX users.
- The first successful sign-in method sets the user's primary email. Later connected provider account emails are connection metadata and do not replace the primary email.
- Provider connection from an already signed-in session uses a signed connect intent so a different provider email links to the current CORTEX user instead of replacing the session user.
- A connected provider account is exclusive to one CORTEX user at a time. The same Google, GitHub, or LinkedIn account cannot be connected to another CORTEX user until it is disconnected from the current user.
- The API owns OAuth initiation, callback handling, connection status, and revocation.
- Postgres stores connection metadata such as `user_id`, `platform`, scopes, external account ID, status, and timestamps.
- Access and refresh tokens are encrypted before storage or stored in a managed secrets vault.
- Workers resolve credentials by `userId` and platform for each Saga step.
- Missing, expired, or revoked credentials map to `auth_required` and move the run to `WAITING_FOR_USER`.
- MCP services receive a scoped credential for the current user request; they should not decide which user's credential to use.

Phase 7.5 implemented GitHub behavior:

- `apps/api` starts GitHub OAuth, handles the callback, exchanges the code, and stores an encrypted access token.
- `apps/worker` resolves a GitHub token by Saga `userId` before executing the GitHub step.
- `mcp/github` accepts the current user's token through the request `Authorization` header.
- `GITHUB_REQUIRE_USER_CONNECTION=true` disables anonymous/env-token fallback for worker execution.

Phase 8 implemented Google behavior:

- `apps/api` starts Google OAuth, handles the callback, exchanges the code, and stores encrypted access/refresh tokens.
- `apps/worker` resolves a Google token by Saga `userId` before executing the Google Sheets step.
- Expiring Google access tokens are refreshed by the worker when a refresh token is available.
- `mcp/google` accepts the current user's token through the request `Authorization` header.
- `GOOGLE_REQUIRE_USER_CONNECTION=true` disables env-token fallback for worker execution.

Phase 9 implemented LinkedIn behavior:

- `apps/api` starts LinkedIn OAuth, handles the callback, exchanges the code, and stores encrypted access/refresh token material when LinkedIn returns it.
- `apps/worker` resolves a LinkedIn token by Saga `userId` before executing the publish step, checks for `w_member_social`, and forwards the token plus author URN to the LinkedIn MCP service.
- `mcp/linkedin` keeps draft generation side-effect free and supports real `POST /rest/posts` publishing only when the request carries `approved: true`.
- `LINKEDIN_REQUIRE_USER_CONNECTION=true` disables env-token fallback for worker execution.

Phase 10 implemented product identity behavior:

- `apps/web` owns Auth.js session handling for Google, GitHub, LinkedIn, and email-password.
- Product OAuth client IDs, client secrets, and provider scopes live in `apps/web/.env.local` because Auth.js provider registration runs in the Next.js process.
- Product provider callback URLs use `http://localhost:3000/api/auth/callback/<provider>`.

Phase 11 implemented runtime cutover behavior:

- `mcp/github`, `mcp/google`, and `mcp/linkedin` default to real adapter mode unless `*_INTEGRATION_MODE=mock` is explicitly set.
- Worker execution requires user-owned connected accounts unless the corresponding `*_REQUIRE_USER_CONNECTION=false` override is explicitly set for isolated tests.
- Legacy API mock execution and failure simulation endpoints are disabled unless `ENABLE_LEGACY_MOCK_ENDPOINTS=true`.
- MCP `/mock/*` inspection/reset/failure routes are disabled unless `ENABLE_MCP_MOCK_ENDPOINTS=true`.
- LinkedIn sign-in should use the minimal OIDC scope `openid profile email`; `w_member_social` is only for publish-capable LinkedIn connection/reconnect flows after the LinkedIn app has that permission.
- `app_users` stores the durable user with unique normalized primary email.
- `auth_provider_accounts` stores exclusive provider account links.
- Provider sign-in can create or refresh the matching `user_connections` row when platform scopes and tokens are granted.
- Provider connection uses `/api/auth/connect/:provider` to create a signed, short-lived connect intent before Auth.js OAuth. The callback consumes that intent and links the provider account to the current session user even when the provider email differs from the user's primary email.
- `apps/web` needs `CONNECTION_TOKEN_ENCRYPTION_KEY` when provider sign-in stores user connection tokens.
- The web app proxies product API calls through `/api/cortex/*` and signs session-user headers for `apps/api`.
- The API OAuth start/callback endpoints remain for legacy direct API smoke tests and are not the primary product sign-in or connection path.
- Direct typed `userId` remains only a transitional API smoke-test path.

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

- `github.read` calls the same MCP tool endpoint. After Phase 11 the adapter defaults to real mode.
- The completed GitHub artifact is reused by downstream retries through the persisted step output.

Phase 7 real GitHub path:

- The same `POST /tools/get-recent-commits` endpoint supports real and explicit mock modes.
- Real mode calls GitHub REST API endpoints for repository metadata and commits and is the Phase 11 default.
- Real mode maps GitHub rate-limit headers into the shared error contract as `GITHUB_RATE_LIMIT` with `failureMode: "retryable"`.
- Auth and permission failures map to `auth_required`.
- Missing repositories or invalid inputs map to `validation_failed`.
- The response includes repository metadata, real commit URLs, summary hints, `source: "github"`, and rate-limit metadata when GitHub returns it.
- The worker persists the GitHub response as the `recent_commits` artifact exactly as it did in mock mode.
- When a user GitHub connection exists, the worker forwards that user's token to the GitHub MCP service for the current request.

Local credentials:

- Put `GITHUB_INTEGRATION_MODE=real` in `mcp/github/.env.local` or omit it, because real mode is the Phase 11 default. `GITHUB_TOKEN=<token>` is optional for adapter smoke tests.
- Public repositories can be read without a token, but unauthenticated GitHub REST calls have low limits.
- Private repositories require token access to repository contents.
- This local token path is for developer smoke tests only. The production GitHub path should use a per-user connected GitHub account once Phase 7.5 is implemented.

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

- `google.sheet` calls the same MCP tool endpoint. After Phase 11 the adapter defaults to real mode.
- Google logging waits until LinkedIn has reached a stable status (`published`, retryable, auth-required, failed, or skipped) so the row does not record a premature `pending` value.
- Retry jobs do not re-run a completed Google step, so the durable artifact remains single-row per workflow.

Phase 8 real Google Sheets path:

- The same `POST /tools/upsert-milestone` endpoint supports real and explicit mock modes. Real mode is the Phase 11 default.
- Real mode requires a spreadsheet ID from the Saga step input or `GOOGLE_SHEETS_SPREADSHEET_ID`.
- The default worksheet is `Milestones`, configurable with `GOOGLE_SHEETS_WORKSHEET_NAME` or request `worksheetName`.
- The adapter reads `A:I`, ensures the expected header row exists, searches column A for `workflowId`, updates the matching row, and appends only when no matching row exists.
- Auth failures map to `auth_required`; rate limits and 5xx responses map to `retryable`; invalid sheet IDs map to `validation_failed`.
- The worker persists the Google response as the `sheet_row` artifact exactly as it did in mock mode.

Local credentials:

- Put `GOOGLE_INTEGRATION_MODE=real` in `mcp/google/.env.local` or omit it, because real mode is the Phase 11 default.
- For user workflows, connect Google through the simulator and keep `GOOGLE_REQUIRE_USER_CONNECTION=true` in `apps/worker/.env.local`.
- `GOOGLE_ACCESS_TOKEN` is allowed only for local adapter smoke tests, not as the product authorization model.

## LinkedIn

Initial capabilities:

- Generate professional post text.
- Save a local draft.
- Publish to LinkedIn only after explicit approval in real mode.
- Simulate rate-limit, timeout, and auth errors only in explicit mock test mode.

Phase 4 mock endpoints:

```http
POST http://localhost:5102/tools/draft-post
POST http://localhost:5102/tools/publish-post
POST http://localhost:5102/mock/failures
GET http://localhost:5102/mock/failures
POST http://localhost:5102/mock/reset
```

The mock publish endpoint is idempotent by `idempotencyKey`. Failure simulation supports `rate_limit`, `timeout`, `auth_required`, and `terminal`. After Phase 11, `/mock/*` routes require `ENABLE_MCP_MOCK_ENDPOINTS=true`.

The Phase 4 mock MCP execution path stores LinkedIn drafts as `linkedin_draft` artifacts and successful mock publishes as `linkedin_post` artifacts. Retryable failures move the LinkedIn Saga step to `RETRY_SCHEDULED`; auth failures move it to `WAITING_FOR_AUTH`.

Phase 5 worker path:

- `linkedin.publish` calls the same MCP tool endpoints. After Phase 11 the adapter defaults to real mode.
- Retryable failures schedule a BullMQ delayed retry job derived from the step idempotency key.
- When max attempts are reached, the step moves to `FAILED` with dead-letter metadata in the persisted error payload.

Production behavior:

- Default to draft-safe behavior.
- Require explicit approval before publishing. Missing approval maps to `LINKEDIN_APPROVAL_REQUIRED` with `failureMode: "auth_required"` so the run waits for user action.
- Store external post ID after successful publish.
- Map LinkedIn 401/403 responses to `auth_required`, 429 and 5xx responses to `retryable`, and invalid request responses to `validation_failed`.
- Reconcile ambiguous publish attempts before retrying.

Phase 9 real LinkedIn path:

- Set `LINKEDIN_INTEGRATION_MODE=real` in `mcp/linkedin/.env.local` or omit it, because real mode is the Phase 11 default.
- Connect LinkedIn through the simulator with `openid profile w_member_social`.
- Start a workflow for the same `userId`.
- If the publish step requires approval, click `Approve publish` in the simulator retry timeline.
- The approved retry calls `POST /rest/posts` through the MCP service and persists a `linkedin_post` artifact.

## OAuth and Secrets

Do not commit real tokens.

Expected secret categories:

- Auth.js secret and provider configuration.
- OpenAI API key and model configuration.
- GitHub app or personal access token for local development only.
- Google OAuth client credentials.
- LinkedIn OAuth client credentials.
- Session/JWT secret for the local app.

Expected user-secret categories:

- GitHub per-user access tokens.
- Google per-user access and refresh tokens.
- LinkedIn per-user access and refresh tokens where supported.

User tokens must be encrypted at rest or delegated to a managed secrets vault. They should be referenced by connection IDs in application data rather than copied into Saga payloads or logs.

## Runtime Mock Retirement

Through Phase 9, mock mode must still use:

- Real Saga state transitions.
- Real worker queues.
- Real idempotency records.
- Real event streaming.

Only platform API calls should be mocked.

From Phase 11 onward, product runtime should not depend on mock MCP responses, mock execution endpoints, or simulator failure toggles. Automated tests may still use test doubles, fake HTTP servers, and fixture responses to cover failure behavior without hitting live external services.
