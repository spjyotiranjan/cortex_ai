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
  spreadsheetId?: string;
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

const DEFAULT_GOOGLE_SHEETS_API_BASE_URL = "https://sheets.googleapis.com/v4";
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

    this.rows.set(input.workflowId, { rowNumber, row });

    return {
      workflowId: input.workflowId,
      action,
      rowNumber,
      range: `${worksheetName}!A${rowNumber}:I${rowNumber}`,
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
    const spreadsheetId = input.spreadsheetId ?? this.config.spreadsheetId;
    if (!spreadsheetId) {
      throw new GoogleToolError(
        {
          code: "GOOGLE_SPREADSHEET_ID_REQUIRED",
          failureMode: "validation_failed",
          message: "spreadsheetId is required for real Google Sheets upsert.",
          raw: {}
        },
        400
      );
    }

    const token = accessToken ?? this.config.accessToken;
    if (!token) {
      throw new GoogleToolError(
        {
          code: "GOOGLE_AUTH_REQUIRED",
          failureMode: "auth_required",
          message: "Google Sheets access token is required.",
          raw: { spreadsheetId }
        },
        401
      );
    }

    const worksheetName = input.worksheetName ?? this.config.worksheetName;
    const tableRange = `${sheetNameForA1(worksheetName)}!A:I`;
    const table = await this.fetchGoogleJson<GoogleValuesResponse>(
      `/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(tableRange)}`,
      token
    );
    const values = table.values ?? [];
    const row = buildMilestoneRow(input);
    const rowValues = milestoneRowValues(row);
    const existingRowIndex = values.findIndex((candidate, index) => index > 0 && candidate[0] === input.workflowId);

    if (!values[0] || !headersLookValid(values[0])) {
      await this.fetchGoogleJson<GoogleWriteResponse>(
        `/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${sheetNameForA1(worksheetName)}!A1:I1`)}?valueInputOption=RAW`,
        token,
        "PUT",
        { values: [MILESTONE_HEADERS] }
      );
    }

    if (existingRowIndex >= 0) {
      const rowNumber = existingRowIndex + 1;
      const range = `${sheetNameForA1(worksheetName)}!A${rowNumber}:I${rowNumber}`;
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

    const appendRange = `${sheetNameForA1(worksheetName)}!A:I`;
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
      range: updatedRange ?? `${sheetNameForA1(worksheetName)}!A${rowNumber}:I${rowNumber}`,
      row,
      spreadsheetId,
      url: spreadsheetUrl(spreadsheetId),
      source: "google"
    };
  }

  private async fetchGoogleJson<T>(
    path: string,
    accessToken: string,
    method: "GET" | "POST" | "PUT" = "GET",
    body?: unknown
  ) {
    const url = `${this.config.apiBaseUrl.replace(/\/$/, "")}${path}`;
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
          message: error instanceof Error ? error.message : "Google Sheets request failed.",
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
    spreadsheetId: env.GOOGLE_SHEETS_SPREADSHEET_ID,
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
    updatedAt: new Date().toISOString()
  };
}

function milestoneRowValues(row: GoogleMilestoneRow) {
  return [
    row.workflowId,
    row.date,
    row.projectName,
    row.milestone,
    row.repoUrl ?? "",
    row.githubSummary,
    row.linkedinStatus,
    row.createdBy,
    row.updatedAt
  ];
}

function headersLookValid(headers: string[]) {
  return MILESTONE_HEADERS.every((header, index) => headers[index] === header);
}

function sheetNameForA1(name: string) {
  return `'${name.replace(/'/g, "''")}'`;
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
