export const VERSION = "0.1.0";

export const DEFAULT_PORTS = {
  web: 3000,
  api: 4000,
  worker: 4100,
  planner: 5000,
  githubMcp: 5101,
  linkedinMcp: 5102,
  googleMcp: 5103
} as const;

export const SERVICE_NAMES = {
  api: "apps/api",
  web: "apps/web",
  worker: "apps/worker",
  planner: "apps/planner",
  githubMcp: "mcp/github",
  linkedinMcp: "mcp/linkedin",
  googleMcp: "mcp/google"
} as const;

export type HealthStatus = "ok";

export interface HealthResponse {
  service: string;
  status: HealthStatus;
  timestamp: string;
  version: string;
}

export function createHealthResponse(service: string): HealthResponse {
  return {
    service,
    status: "ok",
    timestamp: new Date().toISOString(),
    version: VERSION
  };
}

export * from "./contracts";
export * from "./current-platform";
