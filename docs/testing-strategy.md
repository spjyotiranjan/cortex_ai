# Testing Strategy

## Testing Goals

The tests should prove reliability behavior, not just happy-path API responses.

The MVP must verify:

- Planner output validation.
- Saga state transitions.
- Retry behavior.
- Idempotency.
- Platform failure classification.
- Simulator event accuracy.
- Authenticated user isolation.
- Full-plan approval gating.
- Memory extraction and retrieval correctness.
- Knowledge graph Q&A correctness over prior runs, artifacts, platform snapshots, and user memories.

## Production-Parity Test Boundary

From Phase 12.7 onward, tests may use fake model responses, fake HTTP servers, fixtures, and contract doubles, but those fakes must live in test code or isolated test harnesses.

Product runtime code must not require a local-only mock, simulator substitute, typed `userId` shortcut, deterministic planner fallback, or process-level platform token path to pass normal manual testing. E2E tests should exercise the same runtime path as production with environment-specific local values.

## Unit Tests

Cover:

- Shared schema parsing.
- Planner fail-closed behavior when OpenAI configuration or provider output is invalid.
- Planner contract tests using fake LangChain model responses.
- Source-less safe answer-only handling, including simple arithmetic.
- Failure classification helpers.
- Idempotency key generation.
- BullMQ queue selection and derived job IDs.
- Saga transition guards.
- Auth.js session-to-user mapping helpers.
- Unique normalized primary email enforcement.
- Provider-account linking by already-linked platform account and by verified primary email fallback.
- Provider connection uniqueness by platform external account ID.
- Plan approval state guards.
- Memory extraction filters and pgvector query builders.
- Chat intent classification for answer-only, execution-plan, clarification, and unsupported messages.
- Knowledge graph entity/relation normalization and source attribution helpers.
- User memory lifecycle controls: edit, disable, delete, merge, and re-index preserve user intent across later refreshes.

Examples:

```text
invalid planner JSON is rejected
retryable LinkedIn error maps to RETRY_SCHEDULED
Google milestone key is stable across retries
completed step cannot be re-run without reconciliation
delayed retry job does not clear RETRY_SCHEDULED before it is due
```

## Integration Tests

Cover:

- API creates a run and stores plan.
- API maps Google, GitHub, LinkedIn, and email-password sign-in to durable users by already-linked provider account or normalized verified primary email.
- API rejects duplicate user creation for the same normalized primary email.
- API allows a signed-in user to connect a provider account with a different email without changing the user's primary email.
- API rejects connecting the same provider account to two different CORTEX users until it is disconnected from the first user.
- API rejects user-scoped access across authenticated users.
- Web proxy rejects unauthenticated `/api/cortex/*` requests and forwards signed session user headers for authenticated requests.
- API rejects signed session requests that try to access another user's run or connection.
- API stores generated plans without enqueueing jobs before approval.
- API previews, approves, rejects, and cancels generated plans with authenticated ownership checks.
- API refuses to queue unapproved chat-generated plans.
- Worker execution refuses runs whose `context.planReview.required` flag has not been approved.
- API enqueues worker jobs.
- Worker completes GitHub mock step.
- GitHub real adapter maps repository metadata, commit responses, auth failures, and rate limits without making live network calls.
- GitHub repository catalog sync maps `/user/repos` responses into planner resource context and stores them in connection metadata without exposing tokens.
- Google real adapter maps worksheet reads, row updates, auth failures, and duplicate-prevention behavior without making live network calls.
- LinkedIn real adapter maps approval-required, auth, rate-limit, validation, and successful publish responses without making live network calls.
- Worker handles LinkedIn mock rate limit.
- Worker handles LinkedIn connection-required and approval-required states without publishing.
- Google mock upsert avoids duplicate rows.
- Dead-letter metadata is persisted after max retry attempts.
- LangChain `ChatOpenAI` planner adapter handles valid plans, malformed model output, unsupported requests, and provider errors without side effects.
- LangGraph planner graph fails closed on missing OpenAI configuration or invalid OpenAI output.
- LangGraph planner graph preserves pending clarification state by `conversationId` and produces a plan after missing context is supplied.
- LangGraph planner graph isolates thread state by user and does not preserve state for calls without `conversationId`.
- LangGraph planner graph rejects unsupported or under-specified OpenAI-generated tool actions before returning a plan.
- LangGraph planner graph returns canonical workflow subsets for GitHub-only, GitHub-summary, GitHub-plus-LinkedIn, GitHub-plus-Google, and full flagship variants.
- LangGraph planner graph resolves GitHub, Google, and LinkedIn targets from API-provided resource context and stored defaults before asking the user.
- LangGraph planner graph returns selection-oriented clarification when multiple connected resources match and connect/sync guidance when no resource exists.
- LangGraph planner graph does not call MCP write/publish endpoints or enqueue worker jobs.
- Planner emits canonical worker-compatible step IDs and action names for current-platform execution plans.
- Shared current-platform validation rejects unsupported actions before plan persistence.
- API plan approval preflight blocks missing current-platform connections or missing LinkedIn/Google scopes before queueing.
- Worker queue selection and executor startup refuse unknown step/action pairs even if bad data is inserted manually.
- GitHub upstream MCP bridge maps the ready-made `list_commits` MCP tool response into the CORTEX recent-commits contract without changing worker behavior.
- Resource context repository builds planner context from durable user connections, active GitHub repository sync, prior run context, and artifacts without exposing tokens to the planner or UI.
- Product chat requests include API-built resource context and selected resource hints instead of raw repo owner/name or spreadsheet ID fields.
- LangGraph approval interrupt tests prove a generated plan pauses before execution and resumes only after the API persists approval.
- Memory retrieval returns only the authenticated user's memories.
- Knowledge refresh indexes chat conversations, chat messages, completed and active runs, Saga steps/tools, connected resources, platform artifacts, memories, graph entities, relations, and metric snapshots for only the authenticated user.
- Answer-only chat returns sourced responses without creating Saga runs or enqueueing side-effecting worker jobs.
- Knowledge retrieval returns only the authenticated user's entities, memories, artifacts, deterministic graph facts, and platform snapshots.
- Deterministic graph retrieval expands one hop around matched nodes, respects `KNOWLEDGE_GRAPH_CONTEXT_LIMIT`, and does not send the full graph to the planner.
- Read-only platform refreshes are audited, source-labeled, and do not perform writes or publishes.

Use test Postgres and Redis containers.

## End-to-End Tests

The Phase 10+ product E2E path:

1. Sign in with Auth.js locally.
2. Connect GitHub, Google, and LinkedIn.
3. Submit a natural-language workflow request through chat.
4. Confirm the planner creates a valid current-platform plan.
5. Confirm no worker job executes before full-plan approval.
6. Approve the plan.
7. Watch real Saga events until GitHub, LinkedIn, and Google steps complete or wait for user action.
8. Confirm artifacts and final chat summary match persisted server state.
9. Confirm memory extraction stores relevant user facts and excludes unrelated users.
10. Ask a follow-up knowledge question about the completed run and confirm the answer cites stored artifacts.
11. Ask a connected-platform metric question and confirm the answer shows freshness or explains missing scope/data.

## UI Tests

Use Playwright for the chat-first product UI.

Cover:

- Authenticated chat submission.
- Answer-only chat responses with sources and freshness labels.
- Generated plan review and approval.
- Generated plan rejection and cancellation.
- Run dashboard renders steps.
- Retry timeline updates.
- Payload inspector displays selected step data in advanced views.
- LinkedIn connection row starts OAuth and reflects callback state.
- Approval-required LinkedIn steps show an approve action and call `POST /runs/:runId/steps/:stepId/approve`.
- Memory and knowledge views render the graph canvas, select nodes/edges, open linked runs/conversations/artifacts, and list/edit/disable/merge/delete user-scoped records.
- Knowledge search returns source-labeled memories, graph entities, artifacts, and platform snapshots without creating Saga runs.
- Mobile and desktop layouts do not overlap.

Phase 6 implementation note:

- The simulator should be verified against `POST /commands`, `GET /runs/:runId`, `GET /runs/:runId/events`, `POST /runs/:runId/steps/:stepId/retry`, and `POST /runs/:runId/steps/:stepId/approve`.
- Phase 11 product UI tests should not depend on `POST /simulate/failure`; retry and failure behavior should be covered with isolated fakes or explicitly enabled legacy/mock test surfaces.
- Event log assertions should use streamed outbox events, not synthetic client-only events.

## Contract Tests

Use shared fixtures to keep TypeScript and Python models aligned.

Fixtures:

- Valid flagship execution plan.
- Invalid missing dependency plan.
- LinkedIn retryable failure.
- Google duplicate-prevention output.
- GitHub commit artifact.
- General current-platform plan.
- Unsupported platform request.
- Memory extraction output.
- Knowledge graph entity and relation extraction output.
- Knowledge graph canvas rendering, node selection, edge details, and filter behavior.
- Answer-only chat response with source references.

## Manual QA Checklist

- Start services locally.
- Sign in locally.
- Submit a chat workflow request.
- Submit an answer-only chat question about previous flows and confirm no side-effecting workflow runs.
- Inspect the generated plan. After Phase 13, approve the generated plan and confirm execution starts only after approval.
- Switch `mcp/github` to real mode and confirm a public or token-accessible repo produces real commit data.
- After connecting GitHub, refresh planning resources and confirm the repository selector shows real connected-account repositories instead of placeholder prior-run values.
- Simulate LinkedIn timeout.
- Simulate LinkedIn auth error.
- Connect LinkedIn in real mode and confirm an unapproved publish enters `WAITING_FOR_AUTH`.
- Approve the LinkedIn publish from the simulator and confirm the step is re-queued.
- Retry after restoring LinkedIn.
- Refresh browser during run.
- Restart worker during retry wait.
- Confirm run resumes correctly.
- Confirm no product-path runtime mock endpoint is needed for the E2E flow.
- Confirm local and production runtime behavior differ only by env/config values, not alternate implementations.
