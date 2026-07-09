import { afterEach, describe, expect, it, vi } from "vitest";
import { GoogleSheetsMilestoneService, GoogleToolError } from "../src/google-client";

const originalFetch = globalThis.fetch;

describe("GoogleSheetsMilestoneService", () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("keeps mock milestone upserts idempotent by workflow id", async () => {
    const service = new GoogleSheetsMilestoneService({
      mode: "mock",
      apiBaseUrl: "https://sheets.googleapis.com/v4",
      spreadsheetId: "sheet_mock",
      worksheetName: "Milestones"
    });
    const request = {
      workflowId: "run_1",
      projectName: "CORTEX AI",
      milestone: "Authentication module complete",
      githubSummary: "Core authentication work is complete.",
      linkedinStatus: "published",
      createdBy: "user_1"
    };

    const first = await service.upsertMilestone(request);
    const second = await service.upsertMilestone({
      ...request,
      linkedinStatus: "retryable"
    });

    expect(first.action).toBe("inserted");
    expect(second.action).toBe("updated");
    expect(second.rowNumber).toBe(first.rowNumber);
    expect(service.listMockRows()).toHaveLength(1);
  });

  it("updates an existing real Google Sheets row by workflow id", async () => {
    const requests: Array<{ url: string; method: string; body?: unknown }> = [];
    globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      requests.push({
        url: String(url),
        method: init?.method ?? "GET",
        body: init?.body ? JSON.parse(String(init.body)) : undefined
      });

      if (String(url).includes("?fields=spreadsheetId")) {
        return jsonResponse({
          spreadsheetId: "sheet_real",
          properties: { title: "Milestone tracker" },
          sheets: [{ properties: { title: "Milestones" } }]
        });
      }

      if ((init?.method ?? "GET") === "GET") {
        return jsonResponse({
          values: [
            [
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
            ],
            [
              "run_1",
              "2026-07-05",
              "CORTEX AI",
              "Old",
              "",
              "Old",
              "pending",
              "user_1",
              "{}",
              "2026-07-05T00:00:00.000Z"
            ]
          ]
        });
      }

      return jsonResponse({
        updatedRange: "'Milestones'!A2:J2"
      });
    }) as typeof fetch;

    const service = new GoogleSheetsMilestoneService({
      mode: "real",
      apiBaseUrl: "https://sheets.test/v4",
      spreadsheetId: "sheet_real",
      worksheetName: "Milestones"
    });

    const response = await service.upsertMilestone(
      {
        workflowId: "run_1",
        projectName: "CORTEX AI",
        milestone: "Authentication module complete",
        githubSummary: "Core authentication work is complete.",
        linkedinStatus: "published",
        createdBy: "user_1"
      },
      { accessToken: "google_access_token", credentialCacheKey: "conn_1" }
    );

    expect(response).toMatchObject({
      action: "updated",
      rowNumber: 2,
      spreadsheetId: "sheet_real",
      source: "google"
    });
    expect(requests).toHaveLength(3);
    expect(requests[2]).toMatchObject({
      method: "PUT",
      body: {
        values: [
          [
            "run_1",
            expect.any(String),
            "CORTEX AI",
            "Authentication module complete",
            "",
            "Core authentication work is complete.",
            "published",
            "user_1",
            "{}",
            expect.any(String)
          ]
        ]
      }
    });
  });

  it("writes approved plan values into visible sheet columns", async () => {
    const requests: Array<{ url: string; method: string; body?: unknown }> = [];
    globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      requests.push({
        url: String(url),
        method: init?.method ?? "GET",
        body: init?.body ? JSON.parse(String(init.body)) : undefined
      });

      if (String(url).includes("?fields=spreadsheetId")) {
        return jsonResponse({
          spreadsheetId: "sheet_real",
          properties: { title: "Milestone tracker" },
          sheets: [{ properties: { title: "Milestones" } }]
        });
      }

      if ((init?.method ?? "GET") === "GET") {
        return jsonResponse({
          values: [
            [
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
            ],
            [
              "run_plan_values",
              "2026-07-05",
              "CORTEX AI",
              "Old",
              "",
              "Old",
              "pending",
              "user_1",
              "{}",
              "2026-07-05T00:00:00.000Z"
            ]
          ]
        });
      }

      if (String(url).includes("A1%3AL1")) {
        return jsonResponse({ updatedRange: "'Milestones'!A1:L1" });
      }

      return jsonResponse({
        updatedRange: "'Milestones'!A2:L2"
      });
    }) as typeof fetch;

    const service = new GoogleSheetsMilestoneService({
      mode: "real",
      apiBaseUrl: "https://sheets.test/v4",
      spreadsheetId: "sheet_real",
      worksheetName: "Milestones"
    });

    const response = await service.upsertMilestone(
      {
        workflowId: "run_plan_values",
        projectName: "CORTEX AI",
        milestone: "Authentication module complete",
        githubSummary: "Core authentication work is complete.",
        linkedinStatus: "not_requested",
        createdBy: "user_1",
        planValues: {
          "Plan outcome": "Write this visible cell",
          "Commit Count": 3
        },
        requestMetadata: {
          command: "Log the approved plan"
        }
      },
      { accessToken: "google_access_token" }
    );

    expect(response.row.planValues).toEqual({
      "Plan outcome": "Write this visible cell",
      "Commit Count": 3
    });
    expect(requests).toHaveLength(4);
    expect(requests[2]).toMatchObject({
      method: "PUT",
      body: {
        values: [
          [
            "workflow_id",
            "date",
            "project_name",
            "milestone",
            "repo_url",
            "github_summary",
            "linkedin_status",
            "created_by",
            "request_metadata",
            "updated_at",
            "plan_outcome",
            "commit_count"
          ]
        ]
      }
    });
    expect(requests[3]).toMatchObject({
      method: "PUT",
      body: {
        values: [
          [
            "run_plan_values",
            expect.any(String),
            "CORTEX AI",
            "Authentication module complete",
            "",
            "Core authentication work is complete.",
            "not_requested",
            "user_1",
            JSON.stringify({ command: "Log the approved plan" }),
            expect.any(String),
            "Write this visible cell",
            "3"
          ]
        ]
      }
    });
  });

  it("reuses an existing spreadsheet when the requested title already exists", async () => {
    const requests: Array<{ url: string; method: string; body?: unknown }> = [];
    globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      requests.push({
        url: String(url),
        method: init?.method ?? "GET",
        body: init?.body ? JSON.parse(String(init.body)) : undefined
      });

      const requestUrl = String(url);
      const method = init?.method ?? "GET";
      if (method === "GET" && requestUrl.includes("/drive/v3/files")) {
        return jsonResponse({
          files: [{ id: "sheet_existing", name: "Launch Tracker" }]
        });
      }

      if (method === "GET" && requestUrl.includes("?fields=spreadsheetId")) {
        return jsonResponse({
          spreadsheetId: "sheet_existing",
          properties: { title: "Launch Tracker" },
          sheets: [{ properties: { title: "Milestones" } }]
        });
      }

      if (method === "GET") {
        return jsonResponse({ values: [] });
      }

      if (method === "PUT") {
        return jsonResponse({ updatedRange: "'Milestones'!A1:J1" });
      }

      return jsonResponse({
        updates: {
          updatedRange: "'Milestones'!A2:J2"
        }
      });
    }) as typeof fetch;

    const service = new GoogleSheetsMilestoneService({
      mode: "real",
      apiBaseUrl: "https://sheets.test/v4",
      driveApiBaseUrl: "https://www.googleapis.com/drive/v3",
      worksheetName: "Milestones"
    });

    const response = await service.upsertMilestone(
      {
        workflowId: "run_existing_sheet",
        spreadsheetTitle: "Launch Tracker",
        worksheetName: "Milestones",
        projectName: "CORTEX AI",
        milestone: "Authentication module complete",
        githubSummary: "Core authentication work is complete.",
        linkedinStatus: "published",
        createdBy: "user_1"
      },
      { accessToken: "google_access_token" }
    );

    expect(response).toMatchObject({
      action: "inserted",
      spreadsheetId: "sheet_existing",
      source: "google"
    });
    expect(requests.some((request) => request.method === "POST" && request.url.endsWith("/spreadsheets"))).toBe(false);
  });

  it("falls back to title lookup before creation when a provided spreadsheet id is stale", async () => {
    const requests: Array<{ url: string; method: string; body?: unknown }> = [];
    globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      requests.push({
        url: String(url),
        method: init?.method ?? "GET",
        body: init?.body ? JSON.parse(String(init.body)) : undefined
      });

      const requestUrl = String(url);
      const method = init?.method ?? "GET";
      if (method === "GET" && requestUrl.includes("/spreadsheets/stale_sheet")) {
        return jsonResponse({ error: { message: "Requested entity was not found." } }, 404);
      }

      if (method === "GET" && requestUrl.includes("/drive/v3/files")) {
        return jsonResponse({
          files: [{ id: "sheet_existing", name: "Launch Tracker" }]
        });
      }

      if (method === "GET" && requestUrl.includes("/spreadsheets/sheet_existing") && requestUrl.includes("?fields=spreadsheetId")) {
        return jsonResponse({
          spreadsheetId: "sheet_existing",
          properties: { title: "Launch Tracker" },
          sheets: [{ properties: { title: "Milestones" } }]
        });
      }

      if (method === "GET") {
        return jsonResponse({ values: [] });
      }

      if (method === "PUT") {
        return jsonResponse({ updatedRange: "'Milestones'!A1:J1" });
      }

      return jsonResponse({
        updates: {
          updatedRange: "'Milestones'!A2:J2"
        }
      });
    }) as typeof fetch;

    const service = new GoogleSheetsMilestoneService({
      mode: "real",
      apiBaseUrl: "https://sheets.test/v4",
      driveApiBaseUrl: "https://www.googleapis.com/drive/v3",
      worksheetName: "Milestones"
    });

    const response = await service.upsertMilestone(
      {
        workflowId: "run_stale_id",
        spreadsheetId: "stale_sheet",
        spreadsheetTitle: "Launch Tracker",
        worksheetName: "Milestones",
        projectName: "CORTEX AI",
        milestone: "Authentication module complete",
        githubSummary: "Core authentication work is complete.",
        linkedinStatus: "published",
        createdBy: "user_1"
      },
      { accessToken: "google_access_token" }
    );

    expect(response).toMatchObject({
      action: "inserted",
      spreadsheetId: "sheet_existing",
      source: "google"
    });
    expect(requests.some((request) => request.method === "POST" && request.url.endsWith("/spreadsheets"))).toBe(false);
  });

  it("rejects ambiguous spreadsheet titles instead of choosing an arbitrary file", async () => {
    const requests: Array<{ url: string; method: string; body?: unknown }> = [];
    globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      requests.push({
        url: String(url),
        method: init?.method ?? "GET",
        body: init?.body ? JSON.parse(String(init.body)) : undefined
      });

      return jsonResponse({
        files: [
          { id: "sheet_existing_1", name: "Launch Tracker" },
          { id: "sheet_existing_2", name: "Launch Tracker" }
        ]
      });
    }) as typeof fetch;

    const service = new GoogleSheetsMilestoneService({
      mode: "real",
      apiBaseUrl: "https://sheets.test/v4",
      driveApiBaseUrl: "https://www.googleapis.com/drive/v3",
      worksheetName: "Milestones"
    });

    await expect(
      service.upsertMilestone(
        {
          workflowId: "run_ambiguous_sheet",
          spreadsheetTitle: "Launch Tracker",
          worksheetName: "Milestones",
          projectName: "CORTEX AI",
          milestone: "Authentication module complete",
          githubSummary: "Core authentication work is complete.",
          linkedinStatus: "published",
          createdBy: "user_1"
        },
        { accessToken: "google_access_token" }
      )
    ).rejects.toMatchObject({
      errorContract: {
        code: "GOOGLE_SPREADSHEET_TITLE_AMBIGUOUS",
        failureMode: "validation_failed"
      }
    } satisfies Partial<GoogleToolError>);
    expect(requests.some((request) => request.method === "POST")).toBe(false);
  });

  it("creates a spreadsheet when only a spreadsheet title is provided and no exact match exists", async () => {
    const requests: Array<{ url: string; method: string; body?: unknown }> = [];
    globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      requests.push({
        url: String(url),
        method: init?.method ?? "GET",
        body: init?.body ? JSON.parse(String(init.body)) : undefined
      });

      const requestUrl = String(url);
      const method = init?.method ?? "GET";
      if (method === "GET" && requestUrl.includes("/drive/v3/files")) {
        return jsonResponse({ files: [] });
      }

      if (method === "POST" && requestUrl.endsWith("/spreadsheets")) {
        return jsonResponse({
          spreadsheetId: "sheet_created",
          properties: { title: "Launch Tracker" },
          sheets: [{ properties: { title: "Milestones" } }]
        });
      }

      if (method === "GET") {
        return jsonResponse({ values: [] });
      }

      if (method === "PUT") {
        return jsonResponse({ updatedRange: "'Milestones'!A1:J1" });
      }

      return jsonResponse({
        updates: {
          updatedRange: "'Milestones'!A2:J2"
        }
      });
    }) as typeof fetch;

    const service = new GoogleSheetsMilestoneService({
      mode: "real",
      apiBaseUrl: "https://sheets.test/v4",
      driveApiBaseUrl: "https://www.googleapis.com/drive/v3",
      worksheetName: "Milestones"
    });

    const response = await service.upsertMilestone(
      {
        workflowId: "run_new_sheet",
        spreadsheetTitle: "Launch Tracker",
        worksheetName: "Milestones",
        projectName: "CORTEX AI",
        milestone: "Authentication module complete",
        githubSummary: "Core authentication work is complete.",
        linkedinStatus: "published",
        createdBy: "user_1",
        requestMetadata: {
          command: "Log this milestone",
          planStepInput: {
            spreadsheetTitle: "Launch Tracker"
          }
        }
      },
      { accessToken: "google_access_token" }
    );

    expect(response).toMatchObject({
      action: "inserted",
      spreadsheetId: "sheet_created",
      source: "google"
    });
    expect(requests[1]).toMatchObject({
      method: "POST",
      body: {
        properties: { title: "Launch Tracker" },
        sheets: [{ properties: { title: "Milestones" } }]
      }
    });
    expect((requests[4].body as { values: string[][] }).values[0][8]).toBe(
      JSON.stringify({
        command: "Log this milestone",
        planStepInput: {
          spreadsheetTitle: "Launch Tracker"
        }
      })
    );
  });

  it("adds the requested worksheet before writing when the spreadsheet exists", async () => {
    const requests: Array<{ url: string; method: string; body?: unknown }> = [];
    globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      requests.push({
        url: String(url),
        method: init?.method ?? "GET",
        body: init?.body ? JSON.parse(String(init.body)) : undefined
      });

      const requestUrl = String(url);
      const method = init?.method ?? "GET";
      if (method === "GET" && requestUrl.includes("?fields=spreadsheetId")) {
        return jsonResponse({
          spreadsheetId: "sheet_real",
          properties: { title: "Milestone tracker" },
          sheets: [{ properties: { title: "Sheet1" } }]
        });
      }

      if (method === "POST" && requestUrl.includes(":batchUpdate")) {
        return jsonResponse({});
      }

      if (method === "GET") {
        return jsonResponse({ values: [] });
      }

      if (method === "PUT") {
        return jsonResponse({ updatedRange: "'Launch Log'!A1:J1" });
      }

      return jsonResponse({
        updates: {
          updatedRange: "'Launch Log'!A2:J2"
        }
      });
    }) as typeof fetch;

    const service = new GoogleSheetsMilestoneService({
      mode: "real",
      apiBaseUrl: "https://sheets.test/v4",
      spreadsheetId: "sheet_real",
      worksheetName: "Launch Log"
    });

    const response = await service.upsertMilestone(
      {
        workflowId: "run_sheet_tab",
        projectName: "CORTEX AI",
        milestone: "Authentication module complete",
        githubSummary: "Core authentication work is complete.",
        linkedinStatus: "published",
        createdBy: "user_1"
      },
      { accessToken: "google_access_token" }
    );

    expect(response).toMatchObject({
      action: "inserted",
      spreadsheetId: "sheet_real",
      source: "google"
    });
    expect(requests[1]).toMatchObject({
      method: "POST",
      body: {
        requests: [
          {
            addSheet: {
              properties: {
                title: "Launch Log"
              }
            }
          }
        ]
      }
    });
  });

  it("maps Google auth failures to auth_required", async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse(
        {
          error: {
            message: "Request had invalid authentication credentials."
          }
        },
        401
      )
    ) as typeof fetch;

    const service = new GoogleSheetsMilestoneService({
      mode: "real",
      apiBaseUrl: "https://sheets.test/v4",
      spreadsheetId: "sheet_real",
      worksheetName: "Milestones"
    });

    await expect(
      service.upsertMilestone(
        {
          workflowId: "run_1",
          projectName: "CORTEX AI",
          milestone: "Authentication module complete",
          githubSummary: "Core authentication work is complete.",
          linkedinStatus: "published",
          createdBy: "user_1"
        },
        { accessToken: "expired_token" }
      )
    ).rejects.toMatchObject({
      errorContract: {
        code: "GOOGLE_AUTH_REQUIRED",
        failureMode: "auth_required"
      }
    } satisfies Partial<GoogleToolError>);
  });
});

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json"
    }
  });
}
