import { loadServiceEnv } from "./env-loader.mjs";

const services = [
  ["apps/api", "API_PORT", "4000", "/health"],
  ["apps/web", "WEB_PORT", "3000", "/api/health"],
  ["apps/worker", "WORKER_PORT", "4100", "/health"],
  ["apps/planner", "PLANNER_PORT", "5000", "/health"],
  ["mcp/github", "MCP_GITHUB_PORT", "5101", "/health"],
  ["mcp/linkedin", "MCP_LINKEDIN_PORT", "5102", "/health"],
  ["mcp/google", "MCP_GOOGLE_PORT", "5103", "/health"]
];

const endpoints = services.map(([service, portEnv, defaultPort, path]) => {
  const env = loadServiceEnv(service);
  const port = env[portEnv] ?? defaultPort;
  return [service, `http://localhost:${port}${path}`];
});

const check = async ([service, url]) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
  if (!response.ok) {
    throw new Error(`${service} returned HTTP ${response.status}`);
  }

  const body = await response.json();
  if (body.service !== service || body.status !== "ok") {
    throw new Error(`${service} returned an invalid health payload`);
  }

  return { service, url, body };
};

const results = await Promise.allSettled(endpoints.map(check));
let failed = false;

for (const result of results) {
  if (result.status === "fulfilled") {
    console.log(`ok   ${result.value.service} ${result.value.url}`);
  } else {
    failed = true;
    console.error(`fail ${result.reason.message}`);
  }
}

if (failed) {
  process.exitCode = 1;
}
