import type { JsonValue, KnowledgeContextItem, Platform } from "@cortex/shared";
import type { QueryResultRow } from "pg";
import type { Database } from "./database";

type JsonRecord = Record<string, JsonValue>;
type ResourceSource = "user_connection" | "connection_metadata" | "prior_run" | "platform_artifact";

interface ConnectionRow extends QueryResultRow {
  id: string;
  user_id: string;
  platform: "github" | "google" | "linkedin";
  status: "connected" | "revoked" | "expired" | "error";
  external_account_id: string;
  external_account_login: string;
  scopes: string[];
  metadata: JsonRecord;
  updated_at: Date;
}

interface RunContextRow extends QueryResultRow {
  id: string;
  context: JsonRecord;
  updated_at: Date;
}

interface ArtifactRow extends QueryResultRow {
  id: string;
  run_id: string;
  platform: Platform;
  artifact_type: string;
  payload: JsonRecord;
  url: string | null;
  updated_at: Date;
}

export interface ResourceConnectionSummary {
  id: string;
  platform: "github" | "google" | "linkedin";
  status: "connected" | "revoked" | "expired" | "error";
  externalAccountId: string;
  externalAccountLogin: string;
  scopes: string[];
  resourceSync?: JsonRecord;
  updatedAt: string;
}

export interface GitHubRepositoryResource {
  id: string;
  fullName: string;
  owner: string;
  name: string;
  branch: string;
  defaultBranch: string;
  title: string;
  url?: string;
  selected?: boolean;
  isDefault?: boolean;
  source: ResourceSource;
}

export interface GoogleSpreadsheetResource {
  id: string;
  spreadsheetId: string;
  title: string;
  worksheetName?: string;
  worksheets?: string[];
  url?: string;
  selected?: boolean;
  isDefault?: boolean;
  source: ResourceSource;
}

export interface LinkedInIdentityResource {
  id: string;
  title: string;
  authorUrn: string;
  publishCapable: boolean;
  scopes: string[];
  selected: boolean;
  isDefault: boolean;
  source: ResourceSource;
}

export interface UserResourceContext {
  userId: string;
  generatedAt: string;
  sources: ResourceSource[];
  resources: {
    github: {
      connections: ResourceConnectionSummary[];
      repositories: GitHubRepositoryResource[];
    };
    google: {
      connections: ResourceConnectionSummary[];
      spreadsheets: GoogleSpreadsheetResource[];
    };
    linkedin: {
      connections: ResourceConnectionSummary[];
      identities: LinkedInIdentityResource[];
    };
  };
  defaults: {
    github?: {
      repository: GitHubRepositoryResource;
    };
    google?: {
      spreadsheet: GoogleSpreadsheetResource;
    };
    linkedin?: {
      identity: LinkedInIdentityResource;
    };
  };
}

export class ResourceContextRepository {
  constructor(private readonly db: Database) {}

  async buildUserResourceContext(userId: string): Promise<UserResourceContext> {
    const [connections, runContexts, artifacts] = await Promise.all([
      this.listConnections(userId),
      this.listRecentRunContexts(userId),
      this.listRecentArtifacts(userId)
    ]);

    const connected = connections.filter((connection) => connection.status === "connected");
    const githubConnections = connected.filter((connection) => connection.platform === "github");
    const googleConnections = connected.filter((connection) => connection.platform === "google");
    const linkedInConnections = connected.filter((connection) => connection.platform === "linkedin");

    const githubRepositories = dedupeBy(
      [
        ...githubConnections.flatMap((connection) => githubResourcesFromConnection(connection)),
        ...runContexts.flatMap((row) => githubResourcesFromContext(row.context, "prior_run")),
        ...artifacts.flatMap(githubResourcesFromArtifact)
      ].filter((resource) => !isPlaceholderGitHubResource(resource)),
      (resource) => `${resource.fullName}:${resource.branch}`
    );

    const googleSpreadsheets = dedupeBy(
      [
        ...googleConnections.flatMap((connection) => googleResourcesFromConnection(connection)),
        ...runContexts.flatMap((row) => googleResourcesFromContext(row.context, "prior_run")),
        ...artifacts.flatMap(googleResourcesFromArtifact)
      ],
      (resource) => `${resource.spreadsheetId}:${resource.worksheetName ?? ""}`
    );

    const linkedInIdentities = dedupeBy(
      linkedInConnections.flatMap(linkedInIdentitiesFromConnection),
      (identity) => identity.authorUrn
    );

    const defaultGithubRepository = selectDefault(githubRepositories);
    const defaultGoogleSpreadsheet = selectDefault(googleSpreadsheets);
    const defaultLinkedInIdentity = selectDefault(linkedInIdentities);

    return removeUndefined({
      userId,
      generatedAt: new Date().toISOString(),
      sources: ["user_connection", "connection_metadata", "prior_run", "platform_artifact"],
      resources: {
        github: {
          connections: githubConnections.map(connectionSummary),
          repositories: githubRepositories
        },
        google: {
          connections: googleConnections.map(connectionSummary),
          spreadsheets: googleSpreadsheets
        },
        linkedin: {
          connections: linkedInConnections.map(connectionSummary),
          identities: linkedInIdentities
        }
      },
      defaults: {
        github: defaultGithubRepository ? { repository: defaultGithubRepository } : undefined,
        google: defaultGoogleSpreadsheet ? { spreadsheet: defaultGoogleSpreadsheet } : undefined,
        linkedin: defaultLinkedInIdentity ? { identity: defaultLinkedInIdentity } : undefined
      }
    }) as UserResourceContext;
  }

  private async listConnections(userId: string) {
    const result = await this.db.query<ConnectionRow>(
      `
        SELECT
          id,
          user_id,
          platform,
          status,
          external_account_id,
          external_account_login,
          scopes,
          metadata,
          updated_at
        FROM user_connections
        WHERE user_id = $1
        ORDER BY updated_at DESC
      `,
      [userId]
    );
    return result.rows;
  }

  private async listRecentRunContexts(userId: string) {
    const result = await this.db.query<RunContextRow>(
      `
        SELECT id, context, updated_at
        FROM saga_runs
        WHERE user_id = $1
        ORDER BY updated_at DESC
        LIMIT 20
      `,
      [userId]
    );
    return result.rows;
  }

  private async listRecentArtifacts(userId: string) {
    const result = await this.db.query<ArtifactRow>(
      `
        SELECT
          platform_artifacts.id::text AS id,
          platform_artifacts.run_id,
          platform_artifacts.platform,
          platform_artifacts.artifact_type,
          platform_artifacts.payload,
          platform_artifacts.url,
          platform_artifacts.updated_at
        FROM platform_artifacts
        INNER JOIN saga_runs ON saga_runs.id = platform_artifacts.run_id
        WHERE saga_runs.user_id = $1
        ORDER BY platform_artifacts.updated_at DESC
        LIMIT 20
      `,
      [userId]
    );
    return result.rows;
  }
}

export function resourceContextToKnowledge(context: UserResourceContext): KnowledgeContextItem[] {
  const items: KnowledgeContextItem[] = [];

  for (const connection of context.resources.github.connections) {
    items.push(connectionKnowledgeItem(connection, "GitHub", context.resources.github.repositories));
  }

  for (const connection of context.resources.google.connections) {
    items.push(connectionKnowledgeItem(connection, "Google Sheets", context.resources.google.spreadsheets));
  }

  for (const connection of context.resources.linkedin.connections) {
    const identities = context.resources.linkedin.identities.filter((identity) => identity.authorUrn.includes(connection.externalAccountId));
    items.push(connectionKnowledgeItem(connection, "LinkedIn", identities));
  }

  return items;
}

function connectionKnowledgeItem(
  connection: ResourceConnectionSummary,
  label: string,
  resources: Array<{ title: string }>
): KnowledgeContextItem {
  const resourceText =
    resources.length > 0
      ? `Available resources: ${resources.map((resource) => resource.title).join(", ")}.`
      : "No synced selectable resources are available yet.";
  return {
    type: "connection",
    id: connection.id,
    platform: connection.platform,
    title: `${label} connection`,
    freshness: connection.updatedAt,
    text: `${label} is connected as ${connection.externalAccountLogin}. Scopes: ${
      connection.scopes.join(", ") || "none reported"
    }. ${resourceText}`,
    payload: {
      status: connection.status,
      externalAccountLogin: connection.externalAccountLogin,
      resourceCount: resources.length
    }
  };
}

function connectionSummary(row: ConnectionRow): ResourceConnectionSummary {
  const resourceSync = asRecord(row.metadata.resourceSync);
  return removeUndefined({
    id: row.id,
    platform: row.platform,
    status: row.status,
    externalAccountId: row.external_account_id,
    externalAccountLogin: row.external_account_login,
    scopes: row.scopes,
    resourceSync: Object.keys(resourceSync).length > 0 ? resourceSync : undefined,
    updatedAt: toIso(row.updated_at)
  }) as ResourceConnectionSummary;
}

function githubResourcesFromConnection(connection: ConnectionRow) {
  return githubResourcesFromContext(connection.metadata, "connection_metadata");
}

function googleResourcesFromConnection(connection: ConnectionRow) {
  return googleResourcesFromContext(connection.metadata, "connection_metadata");
}

function linkedInIdentitiesFromConnection(connection: ConnectionRow): LinkedInIdentityResource[] {
  const metadata = connection.metadata;
  const explicit = collectMetadataEntries(metadata, "linkedin", ["identities"], ["identity", "defaultIdentity", "selectedIdentity"])
    .map((entry) => linkedInIdentityFromValue(entry, connection, "connection_metadata"))
    .filter(isDefined);
  const base = linkedInIdentityFromValue({}, connection, "user_connection");
  return [base, ...explicit].filter(isDefined);
}

function githubResourcesFromContext(context: JsonRecord, source: ResourceSource): GitHubRepositoryResource[] {
  return [
    githubResourceFromValue(context, source),
    ...collectMetadataEntries(
      context,
      "github",
      ["repositories", "repos", "candidateRepositories"],
      ["repository", "defaultRepository", "selectedRepository", "selectedResource", "default"]
    ).map((entry) => githubResourceFromValue(entry, source))
  ].filter(isDefined);
}

function googleResourcesFromContext(context: JsonRecord, source: ResourceSource): GoogleSpreadsheetResource[] {
  return [
    googleResourceFromValue(context, source),
    ...collectMetadataEntries(
      context,
      "google",
      ["spreadsheets", "sheets", "candidateSpreadsheets"],
      ["spreadsheet", "defaultSpreadsheet", "selectedSpreadsheet", "selectedResource", "default"]
    ).map((entry) => googleResourceFromValue(entry, source))
  ].filter(isDefined);
}

function githubResourcesFromArtifact(row: ArtifactRow): GitHubRepositoryResource[] {
  if (row.platform !== "github") {
    return [];
  }

  const payload = row.payload;
  return [
    githubResourceFromValue(
      {
        ...asRecord(payload.repository),
        fullName: stringValue(asRecord(payload.repository).fullName) ?? stringValue(payload.fullName),
        defaultBranch: stringValue(asRecord(payload.repository).defaultBranch) ?? stringValue(payload.branch),
        url: row.url ?? stringValue(payload.repoUrl)
      },
      "platform_artifact"
    )
  ].filter(isDefined);
}

function googleResourcesFromArtifact(row: ArtifactRow): GoogleSpreadsheetResource[] {
  if (row.platform !== "google") {
    return [];
  }

  return [
    googleResourceFromValue(
      {
        ...row.payload,
        url: row.url ?? stringValue(row.payload.url)
      },
      "platform_artifact"
    )
  ].filter(isDefined);
}

function githubResourceFromValue(value: unknown, source: ResourceSource): GitHubRepositoryResource | null {
  const record = recordFromResourceValue(value);
  const fullName = firstString(record, ["fullName", "nameWithOwner", "repositoryFullName", "selectedRepositoryFullName"]);
  const [ownerFromFullName, nameFromFullName] = fullName ? splitFullName(fullName) : [null, null];
  const owner = firstString(record, ["repoOwner", "owner", "organization", "login"]) ?? ownerFromFullName;
  const name = firstString(record, ["repoName", "name", "repository"]) ?? nameFromFullName;
  if (!owner || !name) {
    return null;
  }

  const branch = firstString(record, ["branch", "defaultBranch"]) ?? "main";
  const normalizedFullName = `${owner}/${name}`;
  return removeUndefined({
    id: `github_repo:${normalizedFullName}:${branch}`,
    fullName: normalizedFullName,
    owner,
    name,
    branch,
    defaultBranch: branch,
    title: firstString(record, ["title", "label"]) ?? normalizedFullName,
    url: firstString(record, ["url", "htmlUrl", "repoUrl"]) ?? `https://github.com/${normalizedFullName}`,
    selected: booleanValue(record.selected),
    isDefault: booleanValue(record.isDefault) || booleanValue(record.default),
    source
  }) as GitHubRepositoryResource;
}

function isPlaceholderGitHubResource(resource: GitHubRepositoryResource) {
  if (resource.source === "connection_metadata" || resource.source === "user_connection") {
    return false;
  }

  return (
    resource.fullName === "example/cortex-ai" ||
    resource.owner === "example" ||
    resource.owner.startsWith("your-") ||
    resource.name.startsWith("your-")
  );
}

function googleResourceFromValue(value: unknown, source: ResourceSource): GoogleSpreadsheetResource | null {
  const record = recordFromResourceValue(value);
  const spreadsheetId = firstString(record, ["spreadsheetId", "sheetId", "id", "selectedSpreadsheetId"]);
  if (!spreadsheetId) {
    return null;
  }

  return removeUndefined({
    id: `google_sheet:${spreadsheetId}`,
    spreadsheetId,
    title: firstString(record, ["title", "name", "label"]) ?? spreadsheetId,
    worksheetName: firstString(record, ["worksheetName", "tabName", "sheetName"]),
    worksheets: stringArray(record.worksheets ?? record.tabs),
    url: firstString(record, ["url", "webViewLink"]) ?? `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`,
    selected: booleanValue(record.selected),
    isDefault: booleanValue(record.isDefault) || booleanValue(record.default),
    source
  }) as GoogleSpreadsheetResource;
}

function linkedInIdentityFromValue(
  value: unknown,
  connection: ConnectionRow,
  source: ResourceSource
): LinkedInIdentityResource | null {
  const record = recordFromResourceValue(value);
  const authorUrn =
    firstString(record, ["authorUrn", "urn", "id"]) ??
    stringValue(connection.metadata.authorUrn) ??
    linkedInAuthorUrn(connection.external_account_id);

  return {
    id: `linkedin_identity:${authorUrn}`,
    title:
      firstString(record, ["title", "name", "label"]) ??
      stringValue(connection.metadata.name) ??
      connection.external_account_login,
    authorUrn,
    publishCapable: connection.scopes.includes("w_member_social"),
    scopes: connection.scopes,
    selected: booleanValue(record.selected) || true,
    isDefault: booleanValue(record.isDefault) || true,
    source
  };
}

function collectMetadataEntries(
  metadata: JsonRecord,
  platform: "github" | "google" | "linkedin",
  collectionKeys: string[],
  singleKeys: string[]
) {
  const roots = [metadata, asRecord(metadata.resources), asRecord(metadata[platform])];
  const entries: unknown[] = [];

  for (const root of roots) {
    for (const key of singleKeys) {
      const value = root[key];
      if (value !== undefined && value !== null) {
        entries.push(value);
      }
    }

    for (const key of collectionKeys) {
      const value = root[key];
      if (Array.isArray(value)) {
        entries.push(...value);
      }
    }
  }

  return entries;
}

function recordFromResourceValue(value: unknown): JsonRecord {
  if (typeof value === "string") {
    return value.includes("/") ? { fullName: value } : { id: value };
  }

  return asRecord(value);
}

function asRecord(value: unknown): JsonRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonRecord) : {};
}

function firstString(record: JsonRecord, keys: string[]) {
  for (const key of keys) {
    const value = stringValue(record[key]);
    if (value) {
      return cleanToken(value);
    }
  }
  return null;
}

function stringValue(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function stringArray(value: unknown) {
  if (!Array.isArray(value)) {
    return undefined;
  }

  const strings = value.map(stringValue).filter(isDefined);
  return strings.length > 0 ? strings : undefined;
}

function booleanValue(value: unknown) {
  return value === true || value === "true" || value === "1";
}

function splitFullName(fullName: string): [string | null, string | null] {
  const parts = cleanToken(fullName).split("/", 2);
  return parts.length === 2 ? [parts[0], parts[1]] : [null, null];
}

function cleanToken(value: string) {
  return value.trim().replace(/^['"`]+|['"`]+$/g, "").replace(/[.,;:]+$/g, "");
}

function linkedInAuthorUrn(externalAccountId: string) {
  return externalAccountId.startsWith("urn:li:person:")
    ? externalAccountId
    : `urn:li:person:${externalAccountId}`;
}

function selectDefault<T extends { selected?: boolean; isDefault?: boolean }>(resources: T[]) {
  return resources.find((resource) => resource.selected || resource.isDefault) ?? (resources.length === 1 ? resources[0] : undefined);
}

function dedupeBy<T>(items: T[], key: (item: T) => string) {
  const seen = new Set<string>();
  const unique: T[] = [];
  for (const item of items) {
    const itemKey = key(item);
    if (seen.has(itemKey)) {
      continue;
    }
    seen.add(itemKey);
    unique.push(item);
  }
  return unique;
}

function removeUndefined<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map(removeUndefined) as T;
  }

  if (!value || typeof value !== "object") {
    return value;
  }

  const next: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    if (child !== undefined) {
      next[key] = removeUndefined(child);
    }
  }
  return next as T;
}

function isDefined<T>(value: T | null | undefined): value is T {
  return value !== null && value !== undefined;
}

function toIso(value: Date | string) {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}
