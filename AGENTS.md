# CORTEX AI Development Guide

This repository is for CORTEX AI, a centralized omnichannel retrieval and task execution platform.

Treat this file as the durable development entrypoint. Before making code changes, read this guide and the relevant documents in `docs/`.

## Required Context Before Coding

Before starting any implementation task, read:

- `docs/repo-map.md`
- `docs/implementation-plan.md`
- `docs/architecture.md`
- `docs/api-contracts.md`
- `docs/saga-and-idempotency.md`
- `docs/decisions.md`

Read additional docs when the task touches their area:

- `docs/local-development.md` for setup, scripts, ports, and local runtime behavior.
- `docs/testing-strategy.md` for unit, integration, end-to-end, and UI test expectations.
- `docs/integration-notes.md` for GitHub, LinkedIn, Google, mock mode, OAuth, and secrets.

Use `docs/repo-map.md` first for the current directory map, service ports, scripts, and implemented endpoints. Do not rely only on planned API contract sections when checking what exists today.

If implementation details are unclear, follow the current phase in `docs/implementation-plan.md`. Default to the earliest incomplete phase rather than jumping ahead.

## Product Goal

CORTEX AI lets a user issue one professional workflow command and have the system plan, execute, retry, and reconcile actions across platforms such as GitHub, LinkedIn, and Google Sheets.

The flagship workflow is:

```text
I just finished the core authentication module for CORTEX AI on GitHub. Summarize my progress, post a professional update to LinkedIn, and log the milestone in my tracking sheet.
```

## Non-Negotiable Architecture Rules

- The LLM plans workflows; deterministic services execute them.
- The planner returns structured execution plans only. It must not call platform APIs or create side effects.
- Postgres is the durable source of truth for Saga state, steps, artifacts, idempotency keys, audit logs, and outbox events.
- Redis and BullMQ are execution queues, not the system of record.
- Every external side effect must have a stable idempotency key.
- Platform integrations must live behind clear boundaries, preferably MCP-style services.
- Production platform access must use user-owned connected accounts; process-level tokens are local development only.
- Workers must be retry-safe, restart-safe, and resumable.
- Failures should produce recoverable states, not silent partial data loss.
- Mock integrations come before real OAuth or real platform APIs.
- The UI must show real server-side Saga state and events, not fake UI-only progress.

## Tech Stack

- `apps/api`: NestJS orchestration API.
- `apps/worker`: BullMQ worker pool in TypeScript.
- `apps/planner`: Python LangGraph planner service with a deterministic fallback for the flagship workflow.
- `apps/web`: Next.js simulator/dashboard.
- `packages/orchestrator`: shared Saga repository, BullMQ queues, and worker execution runtime.
- `packages/shared`: shared TypeScript schemas, event names, constants, and helpers.
- `mcp/github`: GitHub MCP-style service, mock first.
- `mcp/linkedin`: LinkedIn MCP-style service, mock first.
- `mcp/google`: Google Sheets/Drive MCP-style service, mock first.
- `infra`: Docker Compose, Postgres, Redis, migrations, and local infrastructure.

## Expected Monorepo Shape

```text
apps/
  api/              NestJS orchestration API
  worker/           BullMQ worker pool
  planner/          Python LangGraph planner service
  web/              Next.js simulator/dashboard

mcp/
  github/           GitHub MCP server
  linkedin/         LinkedIn MCP server
  google/           Google Sheets/Drive MCP server

packages/
  orchestrator/     Shared Saga repository, queue helpers, worker execution runtime
  shared/           Shared schemas, event names, constants

infra/
  docker-compose.yml
  postgres/
  redis/

docs/
  repo-map.md
  architecture.md
  implementation-plan.md
  api-contracts.md
  saga-and-idempotency.md
  local-development.md
  testing-strategy.md
  integration-notes.md
  decisions.md
```

## Development Order

1. Build shared schemas first.
2. Build mock MCP services before real platform APIs.
3. Build Saga state persistence before workers.
4. Build workers with retries and idempotency.
5. Build the simulator after the event stream exists.
6. Add real GitHub, Google, and LinkedIn integrations last.

Do not introduce real OAuth, real publishing, or platform-specific SDK complexity until the mock end-to-end Saga path works.

## Implementation Rules

- Prefer a working mock end-to-end path before real integration work.
- Validate planner output with shared schemas before storing steps or enqueueing jobs.
- Persist meaningful Saga state transitions in Postgres.
- Derive BullMQ job IDs from idempotency keys where appropriate.
- Make Google Sheets writes upsert by stable workflow or milestone ID; never append blindly on retry.
- Reuse cached GitHub artifacts during downstream retries unless the user explicitly requests refresh.
- LinkedIn publish should begin in draft/mock mode and require explicit approval before real publishing.
- Keep platform adapters narrow; do not leak raw platform SDK details into the orchestrator.
- If a code change alters architecture, update `docs/decisions.md` and the relevant design doc in the same change.

## Verification Expectations

Before calling a feature complete, verify the relevant parts of:

- The mock flagship workflow succeeds end to end.
- LinkedIn simulated failure retries with exponential backoff.
- Google Sheets logging is idempotent and does not duplicate rows.
- Completed GitHub data is cached and reused during retries.
- The UI shows live Saga state transitions.
- Tests cover retry and duplicate-prevention paths.

Run available checks when scripts exist:

```bash
npm run lint
npm run typecheck
npm run test
npm run build
```

For UI work, use Playwright or equivalent browser verification when available.

## Documentation Rule

Documentation is part of the product contract. If a core architecture decision changes, update `docs/decisions.md` and the relevant design document in the same change.

If the implementation and docs conflict, do not silently diverge. Either follow the docs, or make an explicit documented change.

## Codex Working Style

For development tasks:

1. Read this file and the relevant docs.
2. Inspect the current repo before editing.
3. Make the smallest implementation that satisfies the current phase and acceptance criteria.
4. Keep changes scoped to the requested task.
5. Run available verification.
6. Summarize what changed, what was verified, and what remains.
