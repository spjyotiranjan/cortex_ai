# CORTEX AI

CORTEX AI stands for **Centralised Omnichannel Retrieval & Task Execution**.

It is a personal orchestration and knowledge engine for fragmented professional workflows. A user can ask questions through chat about connected platforms, previous runs, artifacts, and metrics, or send a command that CORTEX AI plans and executes across platforms like GitHub, LinkedIn, and Google Sheets.

## Flagship MVP

The first workflow is **Automated Portfolio Launch & Sync**:

```text
I just finished the core authentication module for CORTEX AI on GitHub.
Summarize my progress, post a professional update to LinkedIn,
and log the milestone in my tracking sheet.
```

The system should:

1. Fetch recent GitHub commits or repository metadata.
2. Summarize the technical progress.
3. Draft or publish a LinkedIn update.
4. Log the milestone in Google Sheets.
5. Retry failed platform actions without duplicating completed work.
6. Visualize the distributed Saga state in a simulator.
7. Answer questions later using the user's connected-platform data, previous flows, and stored knowledge graph.

## Architecture Summary

CORTEX AI uses:

- **NestJS** for the orchestration API.
- **Python + LangGraph** for prompt-to-execution-plan reasoning.
- **OpenAI-first planner integration** for structured LLM planning.
- **Auth.js sessions** for product user identity in the Next.js app.
- **Postgres** for durable Saga state.
- **Postgres + pgvector** for the user knowledge graph, semantic search, and automatic user memory.
- **Redis + BullMQ** for retryable background execution.
- **MCP servers** for platform-specific boundaries.
- **Next.js** for the chat-first workspace and control dashboards.

The LLM should produce structured execution plans for action requests and sourced answers for knowledge requests. It should not directly perform side effects. Workers execute validated tasks and persist every transition.

## Documentation

Start here:

- [Architecture](docs/architecture.md)
- [Implementation Plan](docs/implementation-plan.md)
- [API Contracts](docs/api-contracts.md)
- [Saga and Idempotency](docs/saga-and-idempotency.md)
- [Local Development](docs/local-development.md)
- [Testing Strategy](docs/testing-strategy.md)
- [Integration Notes](docs/integration-notes.md)
- [Decisions](docs/decisions.md)

## Current Status

Phases 1 through 9 are implemented for the reliability and integration foundation: the monorepo runs, shared contracts exist, Saga state is durable in Postgres, BullMQ workers process queued execution with retries, the Next.js simulator shows real run state and events, users can connect GitHub, Google, and LinkedIn through OAuth, the GitHub MCP service can fetch real repository metadata and recent commits, the Google MCP service can upsert real Sheets rows idempotently, and the LinkedIn MCP service supports safe draft mode plus approval-gated real publishing.

The roadmap now shifts Phase 10+ toward the actual product: Auth.js sessions, real connected-account execution without product runtime mocks, OpenAI-backed planning and answer synthesis, full-plan approval before side-effecting execution, a chat-first UI with operational dashboards, and a user knowledge graph with pgvector-backed memory.
