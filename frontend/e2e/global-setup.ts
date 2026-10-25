import { execSync } from "node:child_process";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

function canConnect(port: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const socket = net.createConnection({ host: "127.0.0.1", port });
    const finish = (value: boolean): void => {
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(1_500);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

async function waitForPort(port: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await canConnect(port)) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  return false;
}

/**
 * Docker is opt-in through test:docker.  The relative compose path respects
 * the "no hardcoded absolute path" rule; cwd is computed from this file.
 */
export default async function globalSetup(): Promise<void> {
  if (process.env.E2E_USE_DOCKER !== "1") {
    return;
  }

  const frontendRoot = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
  );
  execSync("docker compose -f ../docker-compose.test.yml up -d", {
    cwd: frontendRoot,
    stdio: "inherit",
  });

  // The user-requested initial wait; then poll because pip install/migrate can
  // take longer than five seconds on a cold Docker cache.
  await new Promise((resolve) => setTimeout(resolve, 5_000));
  const webReady = await waitForPort(8000, 180_000);
  const httpsReady = await canConnect(443);
  console.log(
    `E2E docker: web:8000=${webReady ? "up" : "down"}, nginx:443=${
      httpsReady ? "up" : "absent"
    }`,
  );
  if (!webReady) {
    throw new Error(
      "Docker web service did not become reachable on port 8000 within 180s.",
    );
  }
}
