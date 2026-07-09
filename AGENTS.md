# CORTEX AI Development Guide

This repository is for CORTEX AI, a centralized omnichannel retrieval and task execution platform.

Treat this file as the durable development entrypoint. Before making code changes, read this guide and the relevant documents in `docs/`.

## Required Context Before Coding

Before starting any implementation task, read:

- `docs/repo-map.md`
- `docs/implementation-plan.md`
- `docs/architecture.md`
- `docs/langgraph-planner.md`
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
- Production platform access must use user-owned connected accounts; process-level tokens are allowed only for isolated adapter smoke tests or test harnesses.
- Workers must be retry-safe, restart-safe, and resumable.
- Failures should produce recoverable states, not silent partial data loss.
- Through Phase 9, mock integrations were used to prove Saga reliability. From Phase 10 onward, do not add product runtime mocks; use real implementations and keep fakes only in tests.
- From Phase 12.7 onward, all runtime implementation must be production-parity. Local development may change only environment/configuration values such as URLs, credentials, feature flags, test accounts, and local infrastructure endpoints.
- Do not add local-only product implementations, shortcuts, fake adapters, or mock UX paths that must later be replaced for production. If a capability is not ready for the production path, document it as planned instead of shipping a local runtime version.
- General LLM-generated plans must be fully approved by the user before any external side effect executes.
- Chat is not only an execution surface. It must also answer user questions about connected platforms, previous runs, artifacts, metrics, and stored user knowledge.
- Read-only knowledge refreshes may query connected platforms for answer intents when authenticated, audited, and source-labeled. Writes, publishes, updates, and other side effects still require approval.
- User identity must come from Auth.js sessions, not typed `userId` inputs, once Phase 10 starts.
- User memory and the user knowledge graph must be isolated by authenticated user and stored durably with Postgres plus pgvector.
- The UI must show real server-side Saga state and events, not fake UI-only progress.

## Tech Stack

- `apps/api`: NestJS orchestration API.
- `apps/worker`: BullMQ worker pool in TypeScript.
- `apps/planner`: Python LangGraph planner service, OpenAI-first for structured planning and answer synthesis.
- `apps/web`: Next.js chat-first workspace and dashboards, using Auth.js sessions.
- `packages/orchestrator`: shared Saga repository, BullMQ queues, and worker execution runtime.
- `packages/shared`: shared TypeScript schemas, event names, constants, and helpers.
- `mcp/github`: GitHub MCP-style service.
- `mcp/linkedin`: LinkedIn MCP-style service.
- `mcp/google`: Google Sheets/Drive MCP-style service.
- `infra`: Docker Compose, Postgres, pgvector, Redis, migrations, and local infrastructure.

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
  langgraph-planner.md
  implementation-plan.md
  api-contracts.md
  saga-and-idempotency.md
  local-development.md
  testing-strategy.md
  integration-notes.md
  decisions.md
```

## Development Order

Historical Phases 1-9:

1. Build shared schemas first.
2. Build mock MCP services before real platform APIs.
3. Build Saga state persistence before workers.
4. Build workers with retries and idempotency.
5. Build the simulator after the event stream exists.
6. Add real GitHub, Google, and LinkedIn integrations last.

Current Phase 10+ order:

1. Add Auth.js sessions and a durable product user model.
2. Retire runtime mocks from the product path and require real connected accounts.
3. Add OpenAI-backed general planning for current platforms.
4. Add full-plan approval before worker execution.
5. Replace the simulator-first UI with a chat-first workspace plus dashboards.
6. Add a user knowledge graph and automatic memory with Postgres pgvector.
7. Generalize execution across current platforms before adding wider platform coverage.

## Implementation Rules

- Do not add new product runtime mocks after Phase 9. Use real adapters for product behavior and test doubles only in automated tests.
- Keep local and production runtime code paths the same after Phase 12.7; differences belong in env/config/secrets and test fixtures, not alternate implementations.
- Classify each chat message as answer-only, execution-plan, clarification, or unsupported before creating a Saga run.
- Answer-only chat should retrieve from the user's knowledge graph, prior runs, artifacts, memories, and read-only connected-platform snapshots instead of creating execution side effects.
- Validate planner output with shared schemas before storing steps or enqueueing jobs.
- Persist generated plans and require approval of the exact plan version before execution.
- Persist meaningful Saga state transitions in Postgres.
- Derive BullMQ job IDs from idempotency keys where appropriate.
- Make Google Sheets writes upsert by stable workflow or milestone ID; never append blindly on retry.
- Reuse cached GitHub artifacts during downstream retries unless the user explicitly requests refresh.
- LinkedIn publishing and all other side-effecting platform actions must remain approval-gated.
- Keep platform adapters narrow; do not leak raw platform SDK details into the orchestrator.
- If a code change alters architecture, update `docs/decisions.md` and the relevant design doc in the same change.

## Verification Expectations

Before calling a feature complete, verify the relevant parts of:

- Auth.js session ownership is enforced for runs, connections, memories, and artifacts.
- LLM planner output is validated, rejected, or repaired before storage.
- Full-plan approval gates external side effects.
- Answer-only chat returns sourced responses without enqueueing side-effecting worker jobs.
- Real current-platform workflow succeeds end to end with connected accounts.
- LinkedIn retryable failure retries with exponential backoff through controlled tests.
- Google Sheets logging is idempotent and does not duplicate rows.
- Completed GitHub data is cached and reused during retries.
- The chat UI and dashboards show live Saga state transitions.
- Automatic memory extraction, knowledge graph retrieval, and platform snapshots are user-scoped.
- Tests cover retry, duplicate-prevention, auth isolation, approval gating, memory behavior, and knowledge Q&A behavior.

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
