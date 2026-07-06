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

## Unit Tests

Cover:

- Shared schema parsing.
- Planner fallback output.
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
- API enqueues worker jobs.
- Worker completes GitHub mock step.
- GitHub real adapter maps repository metadata, commit responses, auth failures, and rate limits without making live network calls.
- Google real adapter maps worksheet reads, row updates, auth failures, and duplicate-prevention behavior without making live network calls.
- LinkedIn real adapter maps approval-required, auth, rate-limit, validation, and successful publish responses without making live network calls.
- Worker handles LinkedIn mock rate limit.
- Worker handles LinkedIn connection-required and approval-required states without publishing.
- Google mock upsert avoids duplicate rows.
- Dead-letter metadata is persisted after max retry attempts.
- OpenAI planner adapter handles valid plans, malformed model output, unsupported requests, and provider errors without side effects.
- Memory retrieval returns only the authenticated user's memories.
- Answer-only chat returns sourced responses without creating Saga runs or enqueueing side-effecting worker jobs.
- Knowledge retrieval returns only the authenticated user's entities, memories, artifacts, and platform snapshots.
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
- Run dashboard renders steps.
- Retry timeline updates.
- Payload inspector displays selected step data in advanced views.
- LinkedIn connection row starts OAuth and reflects callback state.
- Approval-required LinkedIn steps show an approve action and call `POST /runs/:runId/steps/:stepId/approve`.
- Memory and knowledge views list, edit, disable, merge, and delete user-scoped records.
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
- Answer-only chat response with source references.

## Manual QA Checklist

- Start services locally.
- Sign in locally.
- Submit a chat workflow request.
- Submit an answer-only chat question about previous flows and confirm no side-effecting workflow runs.
- Inspect and approve the generated plan.
- Switch `mcp/github` to real mode and confirm a public or token-accessible repo produces real commit data.
- Simulate LinkedIn timeout.
- Simulate LinkedIn auth error.
- Connect LinkedIn in real mode and confirm an unapproved publish enters `WAITING_FOR_AUTH`.
- Approve the LinkedIn publish from the simulator and confirm the step is re-queued.
- Retry after restoring LinkedIn.
- Refresh browser during run.
- Restart worker during retry wait.
- Confirm run resumes correctly.
- Confirm no product-path runtime mock endpoint is needed for the E2E flow.
