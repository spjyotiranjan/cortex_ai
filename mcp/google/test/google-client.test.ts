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
              "updated_at"
            ],
            ["run_1", "2026-07-05", "CORTEX AI", "Old", "", "Old", "pending", "user_1", "2026-07-05T00:00:00.000Z"]
          ]
        });
      }

      return jsonResponse({
        updatedRange: "'Milestones'!A2:I2"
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
    expect(requests).toHaveLength(2);
    expect(requests[1]).toMatchObject({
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
            expect.any(String)
          ]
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
