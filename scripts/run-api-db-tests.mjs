import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { loadServiceEnv, repoRoot } from "./env-loader.mjs";

const env = {
  ...loadServiceEnv("apps/api"),
  CORTEX_DB_TESTS: "1"
};

const normalizedEnv = Object.fromEntries(
  Object.entries(env)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => [key, String(value)])
);

const tscCli = resolve(repoRoot, "node_modules", "typescript", "bin", "tsc");
const vitestCli = resolve(repoRoot, "node_modules", "vitest", "vitest.mjs");

await run(process.execPath, [tscCli, "-p", "tsconfig.json"], resolve(repoRoot, "packages", "shared"));
await run(
  process.execPath,
  [vitestCli, "run", "test/saga-repository.db.test.ts", "test/mock-mcp-workflow-executor.db.test.ts"],
  resolve(repoRoot, "apps", "api")
);

function run(command, args, cwd) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(command, args, {
      cwd,
      env: normalizedEnv,
      stdio: "inherit",
      windowsHide: true
    });

    child.on("exit", (code, signal) => {
      if (signal) {
        rejectRun(new Error(`Command was terminated by signal ${signal}.`));
        return;
      }

      if (code === 0) {
        resolveRun();
        return;
      }

      rejectRun(new Error(`Command exited with code ${code}.`));
    });

    child.on("error", rejectRun);
  });
}
