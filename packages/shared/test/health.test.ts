import { describe, expect, it } from "vitest";
import { DEFAULT_PORTS, SERVICE_NAMES, createHealthResponse } from "../src";

describe("health helpers", () => {
  it("creates the shared Phase 1 health payload", () => {
    const health = createHealthResponse(SERVICE_NAMES.api);

    expect(health.service).toBe("apps/api");
    expect(health.status).toBe("ok");
    expect(health.version).toBe("0.1.0");
    expect(Date.parse(health.timestamp)).not.toBeNaN();
  });

  it("keeps default ports aligned with the Phase 1 scaffold", () => {
    expect(DEFAULT_PORTS).toMatchObject({
      web: 3000,
      api: 4000,
      worker: 4100,
      planner: 5000,
      githubMcp: 5101,
      linkedinMcp: 5102,
      googleMcp: 5103
    });
  });
});
