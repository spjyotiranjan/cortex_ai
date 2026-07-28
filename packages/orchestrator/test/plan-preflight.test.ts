import { describe, expect, it } from "vitest";
import type { ExecutionPlan } from "@cortex/shared";
import { buildCurrentPlatformPlanPreflight } from "../src/plan-preflight";
import type { UserConnectionRecord } from "../src/connection-repository";

describe("current-platform plan preflight", () => {
  it("blocks approval when a side-effect platform connection is missing", () => {
    const preflight = buildCurrentPlatformPlanPreflight(planWithLinkedInAndGoogle(), [
      connection("github", "conn_github", [])
    ]);

    expect(preflight.status).toBe("blocked");
    expect(preflight.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ platform: "linkedin", status: "blocked" }),
        expect.objectContaining({ platform: "google", status: "blocked" })
      ])
    );
  });

  it("checks LinkedIn and Google write scopes before approval", () => {
    const preflight = buildCurrentPlatformPlanPreflight(planWithLinkedInAndGoogle(), [
      connection("github", "conn_github", []),
      connection("linkedin", "conn_linkedin", ["openid", "profile"]),
      connection("google", "conn_google", ["https://www.googleapis.com/auth/spreadsheets"])
    ]);

    expect(preflight.status).toBe("blocked");
    expect(preflight.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          platform: "linkedin",
          status: "blocked",
          missingScopes: ["w_member_social"]
        }),
        expect.objectContaining({
          platform: "google",
          status: "blocked",
          missingScopes: ["https://www.googleapis.com/auth/drive.metadata.readonly"]
        })
      ])
    );
  });

  it("passes when required connections and scopes are available", () => {
    const preflight = buildCurrentPlatformPlanPreflight(planWithLinkedInAndGoogle(), [
      connection("github", "conn_github", []),
      connection("linkedin", "conn_linkedin", ["w_member_social"]),
      connection("google", "conn_google", [
        "https://www.googleapis.com/auth/spreadsheets",
        "https://www.googleapis.com/auth/drive.metadata.readonly"
      ])
    ]);

    expect(preflight.status).toBe("ok");
    expect(preflight.checks.every((check) => check.status === "ok")).toBe(true);
  });
});

function planWithLinkedInAndGoogle(): ExecutionPlan {
  return {
    version: "1.0",
    summary: "Plan a full current-platform workflow.",
    steps: [
      {
        id: "fetch_github_context",
        platform: "github",
        action: "get_recent_commits",
        dependsOn: [],
        input: {
          repoOwner: "example",
          repoName: "cortex-ai",
          branch: "main"
        },
        retryPolicy: { maxAttempts: 3, backoff: "exponential", baseDelayMs: 30000 },
        idempotencyKey: "planner:fetch_github_context"
      },
      {
        id: "generate_summary",
        platform: "system",
        action: "generate_milestone_summary",
        dependsOn: ["fetch_github_context"],
        input: {
          sourceStepId: "fetch_github_context",
          projectName: "CORTEX AI",
          milestone: "Phase 16"
        },
        retryPolicy: { maxAttempts: 2, backoff: "fixed", baseDelayMs: 10000 },
        idempotencyKey: "planner:generate_summary"
      },
      {
        id: "publish_linkedin_post",
        platform: "linkedin",
        action: "publish_post",
        dependsOn: ["generate_summary"],
        input: {
          sourceStepId: "generate_summary",
          approved: false
        },
        retryPolicy: { maxAttempts: 5, backoff: "exponential", baseDelayMs: 30000 },
        idempotencyKey: "planner:publish_linkedin_post"
      },
      {
        id: "upsert_google_sheet_row",
        platform: "google",
        action: "upsert_milestone",
        dependsOn: ["generate_summary"],
        input: {
          sourceStepId: "generate_summary",
          projectName: "CORTEX AI",
          milestone: "Phase 16",
          spreadsheetTitle: "Milestones"
        },
        retryPolicy: { maxAttempts: 5, backoff: "exponential", baseDelayMs: 30000 },
        idempotencyKey: "planner:upsert_google_sheet_row"
      }
    ]
  };
}

function connection(
  platform: UserConnectionRecord["platform"],
  id: string,
  scopes: string[]
): UserConnectionRecord {
  return {
    id,
    userId: "user_preflight",
    platform,
    status: "connected",
    externalAccountId: `${platform}_account`,
    externalAccountLogin: `${platform}_login`,
    scopes,
    tokenExpiresAt: null,
    metadata: {},
    createdAt: "2026-07-09T00:00:00.000Z",
    updatedAt: "2026-07-09T00:00:00.000Z"
  };
}
