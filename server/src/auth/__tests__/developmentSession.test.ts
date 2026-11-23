import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { RequestHandler } from "express";
import { createServer as createViteServer, loadConfigFromFile } from "vite";
import { afterEach, expect, it, vi } from "vitest";
import { createApp } from "../../http/app.js";
import { BoundedSessionStore } from "../sessionStore.js";
import type { EmployeeStore } from "../../db/people/employees.js";
import type { HomeActionStore } from "../../db/recruitment/homeActions.js";
import { delegatedSdgScopeFixture } from "../../__tests__/fixtures/organisationScope.js";

vi.mock("dotenv", () => ({ default: { config: () => ({}) } }));
vi.mock("../../db/index.js", () => ({ db: undefined, checkDatabase: async () => false }));
afterEach(() => vi.unstubAllEnvs());
const root = fileURLToPath(new URL("../../../../", import.meta.url));
const scratch = process.env.TMPDIR ?? "/home/phill/.hermes/cache/scratch";
const authenticate: RequestHandler = (req, _res, next) =>
  req.logIn({ uid: "fixture", authorizedByGroupSearch: true }, (error) => next(error ?? undefined));
const employeeStore = {
  findByNamecode: async () => ({
    id: 4,
    namecode: "fixture",
    firstName: "Fixture",
    lastName: "Manager",
    securityRole: "manager",
  }),
} as unknown as EmployeeStore;
const actions = [
  {
    id: "screen-cvs",
    label: "CVs to screen",
    icon: "mdi-clipboard-text-search-outline",
    count: 2,
    minRole: "user" as const,
  },
];

async function developmentMode(inheritedMode: string | undefined) {
  const directory = await mkdtemp(join(scratch, "nlistly-dev-mode-"));
  await mkdir(join(directory, "src"));
  await writeFile(
    join(directory, "package.json"),
    await readFile(join(root, "server/package.json"))
  );
  await symlink(join(root, "node_modules"), join(directory, "node_modules"));
  await writeFile(
    join(directory, "src/index.ts"),
    'console.log("NLISTLY_DEV_MODE:" + JSON.stringify(process.env.NODE_ENV ?? null));\n'
  );
  const child = spawn("npm", ["run", "dev"], {
    cwd: directory,
    detached: true,
    env: {
      PATH: process.env.PATH,
      TMPDIR: scratch,
      ...(inheritedMode === undefined ? {} : { NODE_ENV: inheritedMode }),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    return await new Promise<string | null>((resolve, reject) => {
      let output = "";
      const timeout = setTimeout(() => reject(new Error("Development mode probe timed out")), 8000);
      const collect = (data: Buffer) => {
        output += String(data);
        const match = output.match(/NLISTLY_DEV_MODE:([^\r\n]+)\r?\n/);
        if (match) {
          clearTimeout(timeout);
          resolve(JSON.parse(match[1]!) as string | null);
        }
      };
      child.stdout.on("data", collect);
      child.once("error", (error) => {
        clearTimeout(timeout);
        reject(error);
      });
      child.once("exit", () => {
        clearTimeout(timeout);
        reject(new Error("Development mode probe exited before reporting"));
      });
      child.stderr.resume();
    });
  } finally {
    const exited = new Promise<void>((resolve) =>
      child.exitCode !== null || child.signalCode !== null
        ? resolve()
        : child.once("exit", () => resolve())
    );
    if (child.pid) process.kill(-child.pid, "SIGTERM");
    await exited;
    await rm(directory, { recursive: true, force: true });
  }
}
async function listen(server: Server) {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}
const close = (server: Server) =>
  new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve()))
  );

it.each([undefined, "production"])(
  "retains login and home actions through the real dev proxy with inherited NODE_ENV=%s",
  async (inheritedMode) => {
    const mode = await developmentMode(inheritedMode);
    vi.stubEnv("NODE_ENV", mode ?? undefined);
    vi.stubEnv("SESSION_SECRET", "synthetic-development-session-secret");
    vi.stubEnv("TRUST_PROXY", "1");

    const sessions = new BoundedSessionStore();
    const compute = vi.fn<HomeActionStore["compute"]>(async () => ({ role: "manager", actions }));
    const app = createApp({
      authenticate,
      employeeStore,
      sessionStore: sessions,
      organisationStore: delegatedSdgScopeFixture(4),
      homeActionStore: { compute } as unknown as HomeActionStore,
    });
    const directory = await mkdtemp(join(scratch, "nlistly-login-proxy-"));
    const backend = createServer(app);
    const target = await listen(backend);
    const loaded = await loadConfigFromFile(
      { command: "serve", mode: "development" },
      join(root, "client/vite.config.ts")
    );
    const configured = loaded?.config.server?.proxy?.["/api"];
    if (!configured) throw new Error("Application API proxy is missing");
    const proxy = typeof configured === "string" ? target : { ...configured, target };
    const vite = await createViteServer({
      configFile: false,
      envFile: false,
      root: directory,
      appType: "custom",
      logLevel: "silent",
      server: { middlewareMode: true, hmr: false, proxy: { "/api": proxy } },
    });
    const frontend = createServer((req, res) =>
      vite.middlewares(req, res, () => {
        res.statusCode = 404;
        res.end();
      })
    );
    try {
      const origin = await listen(frontend);
      const login = await fetch(`${origin}/api/auth/login`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ username: "fixture", password: "synthetic-only" }),
      });
      expect(login.status).toBe(200);
      const setCookie = login.headers.get("set-cookie");
      const cookie = setCookie?.split(";")[0];
      const home = await fetch(`${origin}/api/home-actions`, {
        headers: cookie ? { Cookie: cookie } : {},
      });
      expect(home.status).toBe(200);
      expect(await home.json()).toEqual({ role: "manager", actions });
      expect(mode).toBe("development");
      expect(setCookie).toContain("HttpOnly");
      expect(setCookie).toContain("SameSite=Lax");
      expect(setCookie).not.toContain("Secure");
      expect((await fetch(`${origin}/api/auth/me`, { headers: { Cookie: cookie! } })).status).toBe(
        200
      );
      expect((await fetch(`${origin}/api/home-actions`)).status).toBe(401);
      expect(compute).toHaveBeenCalledTimes(1);
    } finally {
      await Promise.all([close(frontend), close(backend), vite.close()]);
      sessions.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
  20000
);

it.each([undefined, "production"])(
  "preserves secure production/default-mode proxy cookies with NODE_ENV=%s",
  async (mode) => {
    vi.stubEnv("NODE_ENV", mode);
    vi.stubEnv("SESSION_SECRET", "synthetic-production-session-secret");
    vi.stubEnv("TRUST_PROXY", "1");
    const sessions = new BoundedSessionStore();
    const server = createServer(createApp({ authenticate, employeeStore, sessionStore: sessions }));
    try {
      const origin = await listen(server);
      const login = (headers: Record<string, string>) =>
        fetch(`${origin}/api/auth/login`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...headers },
          body: JSON.stringify({ username: "fixture", password: "synthetic-only" }),
        });
      const secure = await login({ "X-Forwarded-Proto": "https" });
      expect(secure.status).toBe(200);
      expect(secure.headers.get("set-cookie")).toContain("Secure");
      const plain = await login({});
      expect(plain.status).toBe(200);
      expect(plain.headers.get("set-cookie")).toBeNull();
    } finally {
      await close(server);
      sessions.close();
    }
  }
);
