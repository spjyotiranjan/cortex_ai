import {
  type ErrorContract,
  type GoogleMilestoneRow,
  type GoogleUpsertMilestoneRequest,
  type GoogleUpsertMilestoneResponse,
  type JsonValue
} from "@cortex/shared";

type GoogleIntegrationMode = "mock" | "real";

interface GoogleSheetsServiceConfig {
  mode: GoogleIntegrationMode;
  accessToken?: string;
  apiBaseUrl: string;
  driveApiBaseUrl?: string;
  spreadsheetId?: string;
  spreadsheetTitle?: string;
  worksheetName: string;
}

interface GoogleRequestCredential {
  accessToken?: string;
  credentialCacheKey?: string;
}

interface GoogleValuesResponse {
  values?: string[][];
}

interface GoogleWriteResponse {
  updatedRange?: string;
  updates?: {
    updatedRange?: string;
  };
}

interface GoogleSpreadsheetMetadata {
  spreadsheetId: string;
  properties?: {
    title?: string;
  };
  sheets?: Array<{
    properties?: {
      title?: string;
    };
  }>;
}

interface GoogleDriveFile {
  id: string;
  name?: string;
  webViewLink?: string;
}

interface GoogleDriveFilesResponse {
  files?: GoogleDriveFile[];
}

const DEFAULT_GOOGLE_SHEETS_API_BASE_URL = "https://sheets.googleapis.com/v4";
const DEFAULT_GOOGLE_DRIVE_API_BASE_URL = "https://www.googleapis.com/drive/v3";
const DEFAULT_WORKSHEET_NAME = "Milestones";
const MILESTONE_HEADERS = [
  "workflow_id",
  "date",
  "project_name",
  "milestone",
  "repo_url",
  "github_summary",
  "linkedin_status",
  "created_by",
  "request_metadata",
  "updated_at"
];

export class GoogleToolError extends Error {
  constructor(
    readonly errorContract: ErrorContract,
    readonly statusCode: number
  ) {
    super(errorContract.message);
  }
}

export class GoogleSheetsMilestoneService {
  private readonly rows = new Map<string, { rowNumber: number; row: GoogleMilestoneRow }>();

  constructor(private readonly config: GoogleSheetsServiceConfig = googleSheetsServiceConfigFromEnv()) {}

  async upsertMilestone(input: GoogleUpsertMilestoneRequest, credential: GoogleRequestCredential = {}) {
    return this.config.mode === "real"
      ? this.upsertRealMilestone(input, credential.accessToken)
      : this.upsertMockMilestone(input);
  }

  listMockRows() {
    return Array.from(this.rows.values()).map((entry) => ({
      rowNumber: entry.rowNumber,
      ...entry.row
    }));
  }

  resetMockRows() {
    this.rows.clear();
  }

  private upsertMockMilestone(input: GoogleUpsertMilestoneRequest): GoogleUpsertMilestoneResponse {
    const existing = this.rows.get(input.workflowId);
    const action = existing ? "updated" : "inserted";
    const rowNumber = existing?.rowNumber ?? this.rows.size + 2;
    const worksheetName = input.worksheetName ?? this.config.worksheetName;
    const row = buildMilestoneRow(input);
    const headers = milestoneHeadersForRow(row);

    this.rows.set(input.workflowId, { rowNumber, row });

    return {
      workflowId: input.workflowId,
      action,
      rowNumber,
      range: `${worksheetName}!A${rowNumber}:${columnNameForIndex(headers.length)}${rowNumber}`,
      row,
      spreadsheetId: input.spreadsheetId ?? this.config.spreadsheetId,
      url: spreadsheetUrl(input.spreadsheetId ?? this.config.spreadsheetId),
      source: "mock"
    };
  }

  private async upsertRealMilestone(
    input: GoogleUpsertMilestoneRequest,
    accessToken?: string
  ): Promise<GoogleUpsertMilestoneResponse> {
    const token = accessToken ?? this.config.accessToken;
    if (!token) {
      throw new GoogleToolError(
        {
          code: "GOOGLE_AUTH_REQUIRED",
          failureMode: "auth_required",
          message: "Google Sheets access token is required.",
          raw: {
            ...(input.spreadsheetId ?? this.config.spreadsheetId
              ? { spreadsheetId: input.spreadsheetId ?? this.config.spreadsheetId }
              : {}),
            ...(input.spreadsheetTitle ?? this.config.spreadsheetTitle
              ? { spreadsheetTitle: input.spreadsheetTitle ?? this.config.spreadsheetTitle }
              : {})
          }
        },
        401
      );
    }

    const target = await this.resolveSpreadsheetTarget(input, token);
    const spreadsheetId = target.spreadsheetId;
    const worksheetName = target.worksheetName;
    const tableRange = `${sheetNameForA1(worksheetName)}!A:ZZ`;
    const table = await this.fetchGoogleJson<GoogleValuesResponse>(
      `/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(tableRange)}`,
      token
    );
    const values = table.values ?? [];
    const row = buildMilestoneRow(input);
    const headers = headersForWrite(values[0], row);
    const rowValues = milestoneRowValues(row, headers);
    const lastColumn = columnNameForIndex(headers.length);
    const existingRowIndex = values.findIndex((candidate, index) => index > 0 && candidate[0] === input.workflowId);

    if (!headersEqual(values[0], headers)) {
      await this.fetchGoogleJson<GoogleWriteResponse>(
        `/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${sheetNameForA1(worksheetName)}!A1:${lastColumn}1`)}?valueInputOption=RAW`,
        token,
        "PUT",
        { values: [headers] }
      );
    }

    if (existingRowIndex >= 0) {
      const rowNumber = existingRowIndex + 1;
      const range = `${sheetNameForA1(worksheetName)}!A${rowNumber}:${lastColumn}${rowNumber}`;
      const written = await this.fetchGoogleJson<GoogleWriteResponse>(
        `/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}?valueInputOption=USER_ENTERED`,
        token,
        "PUT",
        { values: [rowValues] }
      );

      return {
        workflowId: input.workflowId,
        action: "updated",
        rowNumber,
        range: written.updatedRange ?? range,
        row,
        spreadsheetId,
        url: spreadsheetUrl(spreadsheetId),
        source: "google"
      };
    }

    const appendRange = `${sheetNameForA1(worksheetName)}!A:${lastColumn}`;
    const written = await this.fetchGoogleJson<GoogleWriteResponse>(
      `/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(appendRange)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
      token,
      "POST",
      { values: [rowValues] }
    );
    const updatedRange = written.updates?.updatedRange ?? written.updatedRange;
    const rowNumber = rowNumberFromRange(updatedRange) ?? Math.max(values.length + 1, 2);

    return {
      workflowId: input.workflowId,
      action: "inserted",
      rowNumber,
      range: updatedRange ?? `${sheetNameForA1(worksheetName)}!A${rowNumber}:${lastColumn}${rowNumber}`,
      row,
      spreadsheetId,
      url: spreadsheetUrl(spreadsheetId),
      source: "google"
    };
  }

  private async resolveSpreadsheetTarget(input: GoogleUpsertMilestoneRequest, accessToken: string) {
    const worksheetName = input.worksheetName ?? this.config.worksheetName;
    const spreadsheetTitle = input.spreadsheetTitle ?? this.config.spreadsheetTitle;
    const spreadsheetId = input.spreadsheetId ?? (input.spreadsheetTitle ? undefined : this.config.spreadsheetId);

    if (spreadsheetId) {
      try {
        const metadata = await this.getSpreadsheetMetadata(spreadsheetId, accessToken);
        await this.ensureWorksheetExists(spreadsheetId, worksheetName, accessToken, metadata);
        return {
          spreadsheetId,
          spreadsheetTitle: metadata.properties?.title ?? spreadsheetTitle ?? spreadsheetId,
          worksheetName
        };
      } catch (error) {
        if (
          error instanceof GoogleToolError &&
          error.errorContract.code === "GOOGLE_SPREADSHEET_NOT_FOUND" &&
          spreadsheetTitle
        ) {
          return this.resolveSpreadsheetTargetByTitle(spreadsheetTitle, worksheetName, accessToken);
        }

        throw error;
      }
    }

    if (!spreadsheetTitle) {
      throw new GoogleToolError(
        {
          code: "GOOGLE_SPREADSHEET_TARGET_REQUIRED",
          failureMode: "validation_failed",
          message: "spreadsheetId or spreadsheetTitle is required for real Google Sheets upsert.",
          raw: {}
        },
        400
      );
    }

    return this.resolveSpreadsheetTargetByTitle(spreadsheetTitle, worksheetName, accessToken);
  }

  private async resolveSpreadsheetTargetByTitle(spreadsheetTitle: string, worksheetName: string, accessToken: string) {
    const existing = await this.findSpreadsheetByTitle(spreadsheetTitle, accessToken);
    if (existing) {
      await this.ensureWorksheetExists(existing.id, worksheetName, accessToken);
      return {
        spreadsheetId: existing.id,
        spreadsheetTitle: existing.name ?? spreadsheetTitle,
        worksheetName
      };
    }

    return this.createSpreadsheetTarget(spreadsheetTitle, worksheetName, accessToken);
  }

  private async createSpreadsheetTarget(spreadsheetTitle: string, worksheetName: string, accessToken: string) {
    const created = await this.fetchGoogleJson<GoogleSpreadsheetMetadata>("/spreadsheets", accessToken, "POST", {
      properties: {
        title: spreadsheetTitle
      },
      sheets: [
        {
          properties: {
            title: worksheetName
          }
        }
      ]
    });

    return {
      spreadsheetId: created.spreadsheetId,
      spreadsheetTitle: created.properties?.title ?? spreadsheetTitle,
      worksheetName
    };
  }

  private async ensureWorksheetExists(
    spreadsheetId: string,
    worksheetName: string,
    accessToken: string,
    metadata?: GoogleSpreadsheetMetadata
  ) {
    const current = metadata ?? (await this.getSpreadsheetMetadata(spreadsheetId, accessToken));
    const exists = current.sheets?.some((sheet) => sheet.properties?.title === worksheetName);
    if (exists) {
      return;
    }

    await this.fetchGoogleJson(
      `/spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
      accessToken,
      "POST",
      {
        requests: [
          {
            addSheet: {
              properties: {
                title: worksheetName
              }
            }
          }
        ]
      }
    );
  }

  private async getSpreadsheetMetadata(spreadsheetId: string, accessToken: string) {
    return this.fetchGoogleJson<GoogleSpreadsheetMetadata>(
      `/spreadsheets/${encodeURIComponent(spreadsheetId)}?fields=spreadsheetId,properties/title,sheets/properties/title`,
      accessToken
    );
  }

  private async findSpreadsheetByTitle(spreadsheetTitle: string, accessToken: string) {
    const query = [
      "mimeType='application/vnd.google-apps.spreadsheet'",
      "trashed=false",
      `name=${driveQueryStringLiteral(spreadsheetTitle)}`
    ].join(" and ");
    const response = await this.fetchGoogleDriveJson<GoogleDriveFilesResponse>(
      `/files?q=${encodeURIComponent(query)}&fields=${encodeURIComponent(
        "files(id,name,webViewLink)"
      )}&pageSize=10&spaces=drive&orderBy=${encodeURIComponent("modifiedTime desc")}`,
      accessToken
    );

    const exactMatches = (response.files ?? []).filter((file) => file.name === spreadsheetTitle && file.id);
    if (exactMatches.length > 1) {
      throw new GoogleToolError(
        {
          code: "GOOGLE_SPREADSHEET_TITLE_AMBIGUOUS",
          failureMode: "validation_failed",
          message: `Multiple Google spreadsheets are named "${spreadsheetTitle}". Select a specific spreadsheet instead.`,
          raw: {
            spreadsheetTitle,
            matches: exactMatches.map((file) => ({
              id: file.id,
              name: file.name ?? spreadsheetTitle,
              ...(file.webViewLink ? { webViewLink: file.webViewLink } : {})
            }))
          }
        },
        400
      );
    }

    return exactMatches[0] ?? null;
  }

  private async fetchGoogleJson<T>(
    path: string,
    accessToken: string,
    method: "GET" | "POST" | "PUT" = "GET",
    body?: unknown
  ) {
    return this.fetchGoogleJsonFromBase<T>(this.config.apiBaseUrl, path, accessToken, method, body);
  }

  private async fetchGoogleDriveJson<T>(
    path: string,
    accessToken: string,
    method: "GET" | "POST" | "PUT" = "GET",
    body?: unknown
  ) {
    return this.fetchGoogleJsonFromBase<T>(
      this.config.driveApiBaseUrl ?? DEFAULT_GOOGLE_DRIVE_API_BASE_URL,
      path,
      accessToken,
      method,
      body
    );
  }

  private async fetchGoogleJsonFromBase<T>(
    baseUrl: string,
    path: string,
    accessToken: string,
    method: "GET" | "POST" | "PUT" = "GET",
    body?: unknown
  ) {
    const url = `${baseUrl.replace(/\/$/, "")}${path}`;
    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json"
        },
        body: body ? JSON.stringify(body) : undefined
      });
    } catch (error) {
      throw new GoogleToolError(
        {
          code: "GOOGLE_REQUEST_FAILED",
          failureMode: "retryable",
          message: error instanceof Error ? error.message : "Google request failed.",
          raw: { url }
        },
        503
      );
    }

    const payload = await readJsonResponse(response);
    if (!response.ok) {
      throw googleErrorFromResponse(response, payload, url);
    }

    return payload as T;
  }
}

export function googleSheetsServiceConfigFromEnv(env: NodeJS.ProcessEnv = process.env): GoogleSheetsServiceConfig {
  return {
    mode: env.GOOGLE_INTEGRATION_MODE === "mock" ? "mock" : "real",
    accessToken: env.GOOGLE_ACCESS_TOKEN,
    apiBaseUrl: env.GOOGLE_SHEETS_API_BASE_URL ?? DEFAULT_GOOGLE_SHEETS_API_BASE_URL,
    driveApiBaseUrl: env.GOOGLE_DRIVE_API_BASE_URL ?? DEFAULT_GOOGLE_DRIVE_API_BASE_URL,
    spreadsheetId: env.GOOGLE_SHEETS_SPREADSHEET_ID,
    spreadsheetTitle: env.GOOGLE_SHEETS_SPREADSHEET_TITLE,
    worksheetName: env.GOOGLE_SHEETS_WORKSHEET_NAME ?? DEFAULT_WORKSHEET_NAME
  };
}

function buildMilestoneRow(input: GoogleUpsertMilestoneRequest): GoogleMilestoneRow {
  return {
    workflowId: input.workflowId,
    date: input.date ?? new Date().toISOString().slice(0, 10),
    projectName: input.projectName,
    milestone: input.milestone,
    repoUrl: input.repoUrl ?? null,
    githubSummary: input.githubSummary,
    linkedinStatus: input.linkedinStatus,
    createdBy: input.createdBy,
    planValues: input.planValues ?? {},
    requestMetadata: input.requestMetadata ?? {},
    updatedAt: new Date().toISOString()
  };
}

function milestoneHeadersForRow(row: GoogleMilestoneRow) {
  return mergeHeaders(MILESTONE_HEADERS, planHeaderEntries(row.planValues).map((entry) => entry.header));
}

function headersForWrite(existingHeaders: string[] | undefined, row: GoogleMilestoneRow) {
  const planHeaders = planHeaderEntries(row.planValues).map((entry) => entry.header);
  if (!existingHeaders || !headersLookValid(existingHeaders)) {
    return mergeHeaders(MILESTONE_HEADERS, planHeaders);
  }

  return mergeHeaders(existingHeaders, planHeaders);
}

function milestoneRowValues(row: GoogleMilestoneRow, headers: string[] = milestoneHeadersForRow(row)) {
  const planValuesByHeader = new Map(
    planHeaderEntries(row.planValues).map((entry) => [entry.header, serializePlanValue(entry.value)])
  );

  return headers.map((header) => {
    switch (header) {
      case "workflow_id":
        return row.workflowId;
      case "date":
        return row.date;
      case "project_name":
        return row.projectName;
      case "milestone":
        return row.milestone;
      case "repo_url":
        return row.repoUrl ?? "";
      case "github_summary":
        return row.githubSummary;
      case "linkedin_status":
        return row.linkedinStatus;
      case "created_by":
        return row.createdBy;
      case "request_metadata":
        return JSON.stringify(row.requestMetadata);
      case "updated_at":
        return row.updatedAt;
      default:
        return planValuesByHeader.get(header) ?? "";
    }
  });
}

function headersLookValid(headers: string[]) {
  return MILESTONE_HEADERS.every((header, index) => headers[index] === header);
}

function headersEqual(left: string[] | undefined, right: string[]) {
  if (!left || left.length !== right.length) {
    return false;
  }

  return right.every((header, index) => left[index] === header);
}

function mergeHeaders(baseHeaders: string[], extraHeaders: string[]) {
  const headers = [...baseHeaders];
  const seen = new Set(headers);
  for (const header of extraHeaders) {
    if (!seen.has(header)) {
      headers.push(header);
      seen.add(header);
    }
  }

  return headers;
}

function planHeaderEntries(planValues: Record<string, JsonValue>) {
  const reserved = new Set(MILESTONE_HEADERS);
  const used = new Set<string>();
  return Object.entries(planValues).map(([key, value]) => {
    const normalized = normalizePlanHeader(key);
    const baseHeader = !normalized || reserved.has(normalized) ? `plan_${normalized || "value"}` : normalized;
    let header = baseHeader;
    let suffix = 2;
    while (used.has(header) || reserved.has(header)) {
      header = `${baseHeader}_${suffix}`;
      suffix += 1;
    }
    used.add(header);
    return { key, header, value };
  });
}

function normalizePlanHeader(value: string) {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
}

function serializePlanValue(value: JsonValue) {
  if (value === null) {
    return "";
  }

  if (typeof value === "object") {
    return JSON.stringify(value);
  }

  return String(value);
}

function sheetNameForA1(name: string) {
  return `'${name.replace(/'/g, "''")}'`;
}

function columnNameForIndex(index: number) {
  let value = index;
  let column = "";
  while (value > 0) {
    value -= 1;
    column = String.fromCharCode(65 + (value % 26)) + column;
    value = Math.floor(value / 26);
  }

  return column;
}

function driveQueryStringLiteral(value: string) {
  return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}

function rowNumberFromRange(range: string | undefined) {
  const match = range?.match(/[A-Z]+(\d+):[A-Z]+(\d+)$/);
  if (!match) {
    return undefined;
  }

  const rowNumber = Number(match[1]);
  return Number.isFinite(rowNumber) ? rowNumber : undefined;
}

function spreadsheetUrl(spreadsheetId: string | undefined) {
  return spreadsheetId ? `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit` : undefined;
}

async function readJsonResponse(response: Response) {
  const text = await response.text();
  if (!text) {
    return {};
  }

  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { raw: text };
  }
}

function googleErrorFromResponse(response: Response, body: unknown, url: string) {
  const message = googleErrorMessage(body) ?? `Google Sheets request failed with HTTP ${response.status}.`;
  const retryAfterMs = retryAfterMsFromHeaders(response.headers);

  if (response.status === 401 || response.status === 403) {
    return new GoogleToolError(
      {
        code: "GOOGLE_AUTH_REQUIRED",
        failureMode: "auth_required",
        message,
        raw: { url, body: toJsonValue(body) }
      },
      response.status
    );
  }

  if (response.status === 429 || response.status >= 500) {
    return new GoogleToolError(
      {
        code: response.status === 429 ? "GOOGLE_RATE_LIMIT" : "GOOGLE_HTTP_RETRYABLE",
        failureMode: "retryable",
        message,
        retryAfterMs,
        raw: { url, body: toJsonValue(body) }
      },
      response.status
    );
  }

  if (response.status === 400 || response.status === 404) {
    return new GoogleToolError(
      {
        code: response.status === 404 ? "GOOGLE_SPREADSHEET_NOT_FOUND" : "GOOGLE_INVALID_REQUEST",
        failureMode: "validation_failed",
        message,
        raw: { url, body: toJsonValue(body) }
      },
      response.status
    );
  }

  return new GoogleToolError(
    {
      code: "GOOGLE_HTTP_ERROR",
      failureMode: "terminal",
      message,
      raw: { url, body: toJsonValue(body) }
    },
    response.status
  );
}

function googleErrorMessage(body: unknown) {
  if (body && typeof body === "object" && "error" in body) {
    const error = (body as { error?: { message?: unknown } | string }).error;
    if (typeof error === "string") {
      return error;
    }

    if (error && typeof error.message === "string") {
      return error.message;
    }
  }

  return undefined;
}

function retryAfterMsFromHeaders(headers: Headers) {
  const retryAfter = headers.get("retry-after");
  if (!retryAfter) {
    return undefined;
  }

  const seconds = Number(retryAfter);
  return Number.isFinite(seconds) ? Math.max(0, seconds * 1000) : undefined;
}

function toJsonValue(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}
