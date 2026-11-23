import { spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../../../", import.meta.url));

async function isolatedBoot(overrides: Record<string, string | undefined> = {}) {
  // Never copy/read the deployment .env. Both dotenv's absolute source path and
  // the child's working directory point into this owned, disposable snapshot.
  const snapshot = await mkdtemp(
    join(process.env.TMPDIR ?? "/home/phill/.hermes/cache/scratch", "nlistly-boot-")
  );
  await mkdir(join(snapshot, "server"));
  await cp(join(root, "server/src"), join(snapshot, "server/src"), { recursive: true });
  await writeFile(join(snapshot, "server/package.json"), '{"type":"module"}');
  await writeFile(join(snapshot, ".env"), "");
  await writeFile(
    join(snapshot, "no-outbound.cjs"),
    `
const net = require("node:net");
const original = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : args[0];
  const path = typeof options === "string" ? options : options?.path;
  // tsx alone probes its parent's local IPC pipe. Never allow a TCP target.
  if (typeof path === "string" && path.startsWith(process.env.TMPDIR + "/tsx-") && path.endsWith("/" + process.ppid + ".pipe")) return original.apply(this, args);
  process.stderr.write("OUTBOUND_CONNECTION_ATTEMPT\\n");
  throw new Error("Outbound connections are forbidden in this fixture");
};`
  );
  await symlink(join(root, "node_modules"), join(snapshot, "node_modules"));
  const reservation = createServer();
  await new Promise<void>((resolve) => reservation.listen(0, "127.0.0.1", resolve));
  const port = (reservation.address() as { port: number }).port;
  await new Promise<void>((resolve) => reservation.close(() => resolve()));
  const child = spawn(
    process.execPath,
    [
      "--require",
      join(snapshot, "no-outbound.cjs"),
      "--import",
      join(root, "node_modules/tsx/dist/loader.mjs"),
      join(snapshot, "server/src/index.ts"),
    ],
    {
      cwd: snapshot,
      env: {
        PATH: process.env.PATH,
        TMPDIR: snapshot,
        NODE_ENV: "production",
        PORT: String(port),
        SERVE_CLIENT: "false",
        ...overrides,
      },
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  let output = "";
  child.stdout.on("data", (data) => {
    output += String(data);
  });
  child.stderr.on("data", (data) => {
    output += String(data);
  });
  const started = performance.now();
  const base = `http://127.0.0.1:${port}`;
  try {
    for (;;) {
      if (child.exitCode !== null) throw new Error(`Server exited before HTTP liveness: ${output}`);
      try {
        const live = await fetch(`${base}/api/live`, { signal: AbortSignal.timeout(200) });
        if (live.status === 200) break;
      } catch {}
      if (performance.now() - started > 4500)
        throw new Error(`HTTP liveness was delayed: ${output}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    return {
      base,
      output: () => output,
      elapsed: performance.now() - started,
      close: async () => {
        const exit = new Promise<void>((resolve) => child.once("exit", () => resolve()));
        child.kill("SIGTERM");
        await exit;
        await rm(snapshot, { recursive: true, force: true });
      },
    };
  } catch (error) {
    child.kill("SIGKILL");
    await rm(snapshot, { recursive: true, force: true });
    throw error;
  }
}

describe("real isolated production entry point", () => {
  it("stays HTTP-live with a blank environment and refuses unlock without a cookie", async () => {
    const server = await isolatedBoot();
    try {
      expect(server.elapsed).toBeLessThan(4500);
      expect(await (await fetch(`${server.base}/api/live`)).json()).toEqual({ status: "alive" });
      expect((await fetch(`${server.base}/api/health`)).status).toBe(503);
      const status = await fetch(`${server.base}/api/installation`);
      expect(status.status).toBe(200);
      expect(await status.json()).toEqual({
        state: "unavailable",
        configuration: {
          issues: [
            { key: "DATABASE_HOST", reason: "missing" },
            { key: "DATABASE_NAME", reason: "missing" },
            { key: "DATABASE_USERNAME", reason: "missing" },
            { key: "DATABASE_PASSWORD", reason: "missing" },
            { key: "SESSION_SECRET", reason: "missing" },
            { key: "LDAP_URL", reason: "missing" },
            { key: "LDAP_BASE_DN", reason: "missing" },
            { key: "INSTALLATION_TOKEN", reason: "missing" },
          ],
          canUnlock: false,
        },
      });
      const unlock = await fetch(`${server.base}/api/installation/unlock`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: '{"token":"wrong","DATABASE_URL":"mysql://attacker.invalid/injected"}',
      });
      expect(unlock.status).toBe(503);
      expect(unlock.headers.get("set-cookie")).toBeNull();
      expect(await unlock.json()).toMatchObject({
        code: "configuration_required",
        configuration: { canUnlock: false },
      });
      console.log(
        JSON.stringify({
          proof: "blank-production",
          elapsedMs: Math.round(server.elapsed),
          live: 200,
          health: 503,
          installation: 200,
          unlock: 503,
          cookie: false,
          output: server.output(),
        })
      );
      expect(server.output()).not.toContain("OUTBOUND_CONNECTION_ATTEMPT");
    } finally {
      await server.close();
    }
  }, 15000);

  it.each([
    {
      name: "malformed database",
      environment: { DATABASE_URL: "mysql://synthetic:secret@db.invalid/fixture" },
      key: "DATABASE_URL",
      reason: "invalid",
    },
    {
      name: "missing production secret",
      environment: { SESSION_SECRET: "" },
      key: "SESSION_SECRET",
      reason: "missing",
    },
    {
      name: "missing directory",
      environment: { LDAP_URL: "" },
      key: "LDAP_URL",
      reason: "missing",
    },
    {
      name: "malformed directory",
      environment: { LDAP_URL: "https://directory.invalid" },
      key: "LDAP_URL",
      reason: "invalid",
    },
    {
      name: "invalid separate port",
      environment: {
        DATABASE_URL: "",
        DATABASE_HOST: "db.invalid",
        DATABASE_PORT: "65536",
        DATABASE_NAME: "fixture",
        DATABASE_USERNAME: "fixture",
        DATABASE_PASSWORD: "synthetic",
      },
      key: "DATABASE_PORT",
      reason: "invalid",
    },
    {
      name: "missing separate password",
      environment: {
        DATABASE_URL: "",
        DATABASE_HOST: "db.invalid",
        DATABASE_NAME: "fixture",
        DATABASE_USERNAME: "fixture",
        DATABASE_PASSWORD: "",
      },
      key: "DATABASE_PASSWORD",
      reason: "missing",
    },
    {
      name: "mixed database modes",
      environment: { DATABASE_HOST: "other.invalid" },
      key: "DATABASE_URL",
      reason: "invalid",
    },
  ])(
    "fails closed before any outbound connection with $name",
    async (fixture) => {
      const server = await isolatedBoot({
        DATABASE_URL: "postgres://synthetic:secret@db.invalid/fixture",
        SESSION_SECRET: "synthetic-session-secret",
        LDAP_URL: "ldaps://directory.invalid:636",
        LDAP_BASE_DN: "dc=fixture,dc=invalid",
        INSTALLATION_TOKEN: "synthetic-installation-token-32-chars",
        ...fixture.environment,
      });
      try {
        const response = await fetch(`${server.base}/api/installation`);
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({
          state: "unavailable",
          configuration: {
            issues: [{ key: fixture.key, reason: fixture.reason }],
            canUnlock: false,
          },
        });
        const denied = await fetch(`${server.base}/api/auth/login`, { method: "POST" });
        expect(denied.status).toBe(503);
        expect(denied.headers.get("set-cookie")).toBeNull();
        expect(server.output()).not.toContain("secret");
        expect(server.output()).not.toContain("db.invalid");
        expect(server.output()).not.toContain("OUTBOUND_CONNECTION_ATTEMPT");
      } finally {
        await server.close();
      }
    },
    15000
  );
});
