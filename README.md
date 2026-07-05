# CORTEX AI

CORTEX AI stands for **Centralised Omnichannel Retrieval & Task Execution**.

It is a personal orchestration engine for fragmented professional workflows. A user sends one command through a chat interface or API endpoint, and CORTEX AI plans and executes coordinated actions across platforms like GitHub, LinkedIn, and Google Sheets.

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

## Architecture Summary

CORTEX AI uses:

- **NestJS** for the orchestration API.
- **Python + LangGraph** for prompt-to-execution-plan reasoning.
- **Postgres** for durable Saga state.
- **Redis + BullMQ** for retryable background execution.
- **MCP servers** for platform-specific boundaries.
- **Next.js** for the cross-platform sync simulator.

The LLM should produce structured execution plans. It should not directly perform side effects. Workers execute validated tasks and persist every transition.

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

Phases 1 through 9 are implemented for the MVP path: the monorepo runs, shared contracts exist, Saga state is durable in Postgres, mock MCP services execute the flagship workflow, BullMQ workers process queued execution with retries, the Next.js simulator shows real run state and events, users can connect GitHub, Google, and LinkedIn through OAuth, the GitHub MCP service can fetch real repository metadata and recent commits, the Google MCP service can upsert real Sheets rows idempotently, and the LinkedIn MCP service supports safe draft mode plus approval-gated real publishing.
