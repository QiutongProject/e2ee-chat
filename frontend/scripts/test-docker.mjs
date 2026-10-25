import { execFileSync } from "node:child_process";
import path from "node:path";

const frontendRoot = path.resolve(import.meta.dirname, "..");
const env = {
  ...process.env,
  E2E_USE_DOCKER: "1",
  E2E_BASE_URL: "http://localhost:8000",
};

function run(command: string, args: string[]): void {
  execFileSync(command, args, {
    cwd: frontendRoot,
    stdio: "inherit",
    env,
  });
}

try {
  run("docker", [
    "compose",
    "-f",
    "../docker-compose.test.yml",
    "up",
    "-d",
  ]);
  run(process.execPath, ["node_modules/playwright/cli.js", "test"]);
} finally {
  run("docker", [
    "compose",
    "-f",
    "../docker-compose.test.yml",
    "down",
    "-v",
  ]);
}
