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

## Unit Tests

Cover:

- Shared schema parsing.
- Planner fallback output.
- Failure classification helpers.
- Idempotency key generation.
- BullMQ queue selection and derived job IDs.
- Saga transition guards.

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
- API enqueues worker jobs.
- Worker completes GitHub mock step.
- GitHub real adapter maps repository metadata, commit responses, auth failures, and rate limits without making live network calls.
- Google real adapter maps worksheet reads, row updates, auth failures, and duplicate-prevention behavior without making live network calls.
- LinkedIn real adapter maps approval-required, auth, rate-limit, validation, and successful publish responses without making live network calls.
- Worker handles LinkedIn mock rate limit.
- Worker handles LinkedIn connection-required and approval-required states without publishing.
- Google mock upsert avoids duplicate rows.
- Dead-letter metadata is persisted after max retry attempts.

Use test Postgres and Redis containers.

## End-to-End Tests

The flagship E2E path:

1. Submit the user command.
2. Watch events until GitHub completes.
3. Watch Google complete.
4. Force LinkedIn rate limit.
5. Confirm run enters `PARTIALLY_COMPLETE_RETRYING`.
6. Disable rate limit.
7. Confirm LinkedIn completes.
8. Confirm run becomes `COMPLETED`.
9. Confirm Google has only one row for the workflow ID.

## UI Tests

Use Playwright for the simulator.

Cover:

- Command submission.
- Graph renders steps.
- Retry timeline updates.
- Failure toggles call the API.
- Payload inspector displays selected step data.
- LinkedIn connection row starts OAuth and reflects callback state.
- Approval-required LinkedIn steps show an approve action and call `POST /runs/:runId/steps/:stepId/approve`.
- Mobile and desktop layouts do not overlap.

Phase 6 implementation note:

- The simulator should be verified against `POST /commands`, `GET /runs/:runId`, `GET /runs/:runId/events`, and `POST /simulate/failure`.
- Event log assertions should use streamed outbox events, not synthetic client-only events.

## Contract Tests

Use shared fixtures to keep TypeScript and Python models aligned.

Fixtures:

- Valid flagship execution plan.
- Invalid missing dependency plan.
- LinkedIn retryable failure.
- Google duplicate-prevention output.
- GitHub commit artifact.

## Manual QA Checklist

- Start services locally.
- Submit flagship command.
- Switch `mcp/github` to real mode and confirm a public or token-accessible repo produces real commit data.
- Simulate LinkedIn timeout.
- Simulate LinkedIn auth error.
- Connect LinkedIn in real mode and confirm an unapproved publish enters `WAITING_FOR_AUTH`.
- Approve the LinkedIn publish from the simulator and confirm the step is re-queued.
- Retry after restoring LinkedIn.
- Refresh browser during run.
- Restart worker during retry wait.
- Confirm run resumes correctly.
