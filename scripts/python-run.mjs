import { spawnSync } from "node:child_process";

const args = process.argv.slice(2);
const separatorIndex = args.indexOf("--");

if (separatorIndex === -1) {
  console.error("Usage: node scripts/python-run.mjs -- python-args...");
  process.exit(1);
}

const pythonArgs = args.slice(separatorIndex + 1);
if (pythonArgs.length === 0) {
  console.error("Missing python arguments.");
  process.exit(1);
}

const candidates = [
  process.env.PYTHON ? { command: process.env.PYTHON, args: [] } : null,
  { command: "py", args: ["-3"] },
  { command: "python3", args: [] },
  { command: "python", args: [] }
].filter(Boolean);

const resolved = candidates.find((candidate) => isAvailable(candidate.command, candidate.args));

if (!resolved) {
  console.error("No Python launcher found. Install Python 3.11+ or set the PYTHON environment variable.");
  process.exit(1);
}

const result = spawnSync(resolved.command, [...resolved.args, ...pythonArgs], {
  stdio: "inherit",
  windowsHide: true
});

if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}

process.exit(result.status ?? 1);

function isAvailable(command, prefixArgs) {
  const probe = spawnSync(command, [...prefixArgs, "--version"], {
    encoding: "utf8",
    windowsHide: true
  });

  return !probe.error && typeof probe.status === "number" && probe.status === 0;
}
