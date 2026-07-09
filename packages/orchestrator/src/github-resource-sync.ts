import {
  DEFAULT_PORTS,
  GitHubListRepositoriesResponseSchema,
  type GitHubRepositoryCatalogItem,
  type JsonValue
} from "@cortex/shared";
import { ConnectionRepository, type UserConnectionRecord } from "./connection-repository";

type JsonRecord = Record<string, JsonValue>;

export interface GitHubResourceSyncOptions {
  mcpBaseUrl?: string;
  ttlMs?: number;
}

export class GitHubResourceSyncService {
  private readonly mcpBaseUrl: string;
  private readonly ttlMs: number;

  constructor(
    private readonly connectionRepository: ConnectionRepository,
    options: GitHubResourceSyncOptions = {}
  ) {
    this.mcpBaseUrl = options.mcpBaseUrl ?? githubMcpBaseUrl();
    this.ttlMs = options.ttlMs ?? Number(process.env.GITHUB_RESOURCE_SYNC_TTL_MS ?? 5 * 60 * 1000);
  }

  async refreshUserRepositories(userId: string, options: { force?: boolean } = {}) {
    const connections = await this.connectionRepository.listUserConnections(userId, "github");
    const results = [];

    for (const connection of connections.filter((candidate) => candidate.status === "connected")) {
      results.push(await this.refreshConnectionRepositories(userId, connection, options));
    }

    return results;
  }

  private async refreshConnectionRepositories(
    userId: string,
    connection: UserConnectionRecord,
    options: { force?: boolean }
  ) {
    if (!options.force && !this.isRefreshNeeded(connection)) {
      return {
        connectionId: connection.id,
        status: "skipped_fresh" as const
      };
    }

    let credential;
    try {
      credential = await this.connectionRepository.getAccessTokenForConnection(connection.id, userId);
    } catch (error) {
      await this.recordSyncError(connection.id, userId, {
        code: "GITHUB_RESOURCE_SYNC_CREDENTIAL_UNAVAILABLE",
        message: error instanceof Error ? error.message : "GitHub credential could not be loaded."
      });
      return {
        connectionId: connection.id,
        status: "error" as const
      };
    }

    if (!credential) {
      return {
        connectionId: connection.id,
        status: "missing_credential" as const
      };
    }

    let response: Response;
    let payload: unknown;
    try {
      response = await fetch(`${this.mcpBaseUrl.replace(/\/$/, "")}/tools/list-repositories`, {
        headers: {
          Authorization: `Bearer ${credential.accessToken}`,
          "X-Cortex-Connection-Id": connection.id
        }
      });
      payload = await response.json().catch(() => ({}));
    } catch (error) {
      await this.recordSyncError(connection.id, userId, {
        code: "GITHUB_RESOURCE_SYNC_UNAVAILABLE",
        message: error instanceof Error ? error.message : "GitHub repository sync is unavailable."
      });
      return {
        connectionId: connection.id,
        status: "error" as const
      };
    }

    if (!response.ok) {
      await this.recordSyncError(connection.id, userId, errorSummary(payload));
      if (isAuthRequired(payload)) {
        await this.connectionRepository.markConnectionStatus(connection.id, "expired", userId);
      }

      return {
        connectionId: connection.id,
        status: "error" as const
      };
    }

    const parsedResult = GitHubListRepositoriesResponseSchema.safeParse(payload);
    if (!parsedResult.success) {
      await this.recordSyncError(connection.id, userId, {
        code: "GITHUB_RESOURCE_SYNC_INVALID_RESPONSE",
        message: "GitHub repository sync returned an invalid response."
      });
      return {
        connectionId: connection.id,
        status: "error" as const
      };
    }

    const parsed = parsedResult.data;
    if (parsed.source !== "github") {
      await this.recordSyncError(connection.id, userId, {
        code: "GITHUB_RESOURCE_SYNC_NOT_REAL",
        message: "GitHub repository sync requires mcp/github real mode."
      });
      return {
        connectionId: connection.id,
        status: "error" as const
      };
    }

    const repositories = parsed.repositories.map(repositoryMetadata);
    await this.connectionRepository.patchConnectionMetadata(connection.id, userId, {
      repositories,
      defaultRepository: repositories.length === 1 ? repositories[0] : null,
      github: {
        repositories,
        defaultRepository: repositories.length === 1 ? repositories[0] : null
      },
      resourceSync: {
        github: {
          status: "ok",
          refreshedAt: parsed.refreshedAt,
          repositoryCount: repositories.length,
          source: "mcp/github"
        }
      }
    });

    return {
      connectionId: connection.id,
      status: "refreshed" as const,
      repositoryCount: repositories.length
    };
  }

  private async recordSyncError(connectionId: string, userId: string, error: JsonRecord) {
    await this.connectionRepository.patchConnectionMetadata(connectionId, userId, {
      resourceSync: {
        github: {
          status: "error",
          refreshedAt: new Date().toISOString(),
          error
        }
      }
    });
  }

  private isRefreshNeeded(connection: UserConnectionRecord) {
    const metadata = asRecord(connection.metadata);
    const resourceSync = asRecord(asRecord(metadata.resourceSync).github);
    const refreshedAt = stringValue(resourceSync.refreshedAt);
    const repositories = arrayValue(metadata.repositories) ?? arrayValue(asRecord(metadata.github).repositories) ?? [];

    if (repositories.length === 0 || !refreshedAt) {
      return true;
    }

    return Date.now() - new Date(refreshedAt).getTime() > this.ttlMs;
  }
}

function repositoryMetadata(repository: GitHubRepositoryCatalogItem): JsonRecord {
  return {
    id: `github_repo:${repository.fullName}:${repository.defaultBranch}`,
    fullName: repository.fullName,
    owner: repository.owner,
    name: repository.name,
    branch: repository.defaultBranch,
    defaultBranch: repository.defaultBranch,
    title: repository.fullName,
    url: repository.url,
    private: repository.private,
    visibility: repository.visibility,
    description: repository.description,
    pushedAt: repository.pushedAt,
    source: "github"
  };
}

function errorSummary(payload: unknown): JsonRecord {
  const record = asRecord(payload);
  return {
    code: stringValue(record.code) ?? "GITHUB_RESOURCE_SYNC_FAILED",
    message: stringValue(record.message) ?? "GitHub repository sync failed."
  };
}

function isAuthRequired(payload: unknown) {
  return stringValue(asRecord(payload).failureMode) === "auth_required";
}

function asRecord(value: unknown): JsonRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonRecord) : {};
}

function stringValue(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function arrayValue(value: unknown) {
  return Array.isArray(value) ? value : null;
}

function githubMcpBaseUrl() {
  return process.env.MCP_GITHUB_URL ?? `http://localhost:${DEFAULT_PORTS.githubMcp}`;
}
