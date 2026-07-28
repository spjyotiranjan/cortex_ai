import {
  requiredCurrentPlatformConnections,
  type ExecutionPlan,
  type Platform
} from "@cortex/shared";
import type { UserConnectionRecord } from "./connection-repository";

export type PlanPreflightStatus = "ok" | "blocked";

export interface PlanPreflightCheck {
  platform: Platform;
  status: PlanPreflightStatus;
  connectionId: string | null;
  message: string;
  requiredScopes: string[];
  missingScopes: string[];
}

export interface PlanPreflightResult {
  status: PlanPreflightStatus;
  checks: PlanPreflightCheck[];
}

const GOOGLE_SPREADSHEETS_SCOPE = "https://www.googleapis.com/auth/spreadsheets";
const GOOGLE_DRIVE_METADATA_SCOPE = "https://www.googleapis.com/auth/drive.metadata.readonly";

export function buildCurrentPlatformPlanPreflight(
  plan: ExecutionPlan,
  connections: UserConnectionRecord[]
): PlanPreflightResult {
  const checks = requiredCurrentPlatformConnections(plan).map((platform) =>
    preflightPlatform(platform, plan, connections)
  );

  return {
    status: checks.some((check) => check.status === "blocked") ? "blocked" : "ok",
    checks
  };
}

function preflightPlatform(
  platform: Platform,
  plan: ExecutionPlan,
  connections: UserConnectionRecord[]
): PlanPreflightCheck {
  const connection = connections.find((candidate) => candidate.platform === platform && candidate.status === "connected");
  const requiredScopes = requiredScopesForPlatform(platform, plan);
  const missingScopes = connection ? missingRequiredScopes(connection.scopes, requiredScopes) : requiredScopes;

  if (!connection) {
    return {
      platform,
      status: "blocked",
      connectionId: null,
      message: `Connect ${platform} before approving this plan.`,
      requiredScopes,
      missingScopes
    };
  }

  if (missingScopes.length > 0) {
    return {
      platform,
      status: "blocked",
      connectionId: connection.id,
      message: `Reconnect ${platform} with the required permissions before approving this plan.`,
      requiredScopes,
      missingScopes
    };
  }

  return {
    platform,
    status: "ok",
    connectionId: connection.id,
    message: `${platform} connection is ready.`,
    requiredScopes,
    missingScopes: []
  };
}

function requiredScopesForPlatform(platform: Platform, plan: ExecutionPlan) {
  if (platform === "linkedin") {
    return plan.steps.some((step) => step.platform === "linkedin" && step.action === "publish_post")
      ? ["w_member_social"]
      : [];
  }

  if (platform === "google") {
    const scopes = [GOOGLE_SPREADSHEETS_SCOPE];
    const needsDriveMetadata = plan.steps.some(
      (step) =>
        step.platform === "google" &&
        step.action === "upsert_milestone" &&
        typeof step.input.spreadsheetId !== "string" &&
        typeof step.input.spreadsheetTitle === "string"
    );
    if (needsDriveMetadata) {
      scopes.push(GOOGLE_DRIVE_METADATA_SCOPE);
    }
    return scopes;
  }

  return [];
}

function missingRequiredScopes(grantedScopes: string[], requiredScopes: string[]) {
  if (requiredScopes.length === 0) {
    return [];
  }

  const granted = new Set(grantedScopes);
  return requiredScopes.filter((scope) => !granted.has(scope));
}
