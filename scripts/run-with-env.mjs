import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { loadServiceEnv, repoRoot } from "./env-loader.mjs";

const args = process.argv.slice(2);
let envDir = process.cwd();
let portEnv;
let defaultPort;
let separatorIndex = args.indexOf("--");

if (separatorIndex === -1) {
  console.error("Usage: node scripts/run-with-env.mjs [--env-dir path] [--port-env NAME] [--default-port PORT] -- command [args...]");
  process.exit(1);
}

for (let index = 0; index < separatorIndex; index += 1) {
  const flag = args[index];
  const value = args[index + 1];

  if (flag === "--env-dir") {
    envDir = value;
    index += 1;
  } else if (flag === "--port-env") {
    portEnv = value;
    index += 1;
  } else if (flag === "--default-port") {
    defaultPort = value;
    index += 1;
  } else {
    console.error(`Unknown option: ${flag}`);
    process.exit(1);
  }
}

const command = args.slice(separatorIndex + 1);
if (command.length === 0) {
  console.error("Missing command to run.");
  process.exit(1);
}

const env = loadServiceEnv(envDir);
const resolvedPort = portEnv ? env[portEnv] ?? defaultPort : defaultPort;
if (resolvedPort && !env.PORT) {
  env.PORT = resolvedPort;
}

const commandArgs = command.map((arg) => (arg === "{PORT}" ? env.PORT ?? "" : arg));

function resolveCommand(commandName) {
  if (commandName === "tsx") {
    return {
      command: process.execPath,
      args: [resolve(repoRoot, "node_modules", "tsx", "dist", "cli.mjs")]
    };
  }

  if (commandName === "next") {
    return {
      command: process.execPath,
      args: [resolve(repoRoot, "node_modules", "next", "dist", "bin", "next")]
    };
  }

  return {
    command: commandName,
    args: []
  };
}

const resolvedCommand = resolveCommand(commandArgs[0]);
const child = spawn(resolvedCommand.command, [...resolvedCommand.args, ...commandArgs.slice(1)], {
  cwd: process.cwd(),
  env,
  stdio: "inherit",
  windowsHide: true
});

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }

  process.exit(code ?? 0);
});

child.on("error", (error) => {
  console.error(error.message);
  process.exit(1);
});
