import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import session from "express-session";
import { createServer as createViteServer, loadConfigFromFile } from "vite";
import { expect, it, vi } from "vitest";
import { installationRoutes } from "../routes.js";
import type { InstallationStore } from "../store.js";

async function listen(server: Server) {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}
const close = (server: Server) =>
  new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve()))
  );

it("preserves browser origin through the real development proxy while rejecting foreign origins", async () => {
  const directory = await mkdtemp(
    join(process.env.TMPDIR ?? "/home/phill/.hermes/cache/scratch", "nlistly-proxy-")
  );
  const token = "synthetic-proxy-installation-token-32-characters";
  vi.stubEnv("INSTALLATION_TOKEN", token);
  const diagnose = vi.fn(async () => ({
    schema: "synthetic",
    account: "synthetic",
    version: "18.7",
    privileges: "verified",
  }));
  const store = {
    status: async () => ({ state: "setup", stage: "database" }),
    diagnose,
  } as unknown as InstallationStore;
  const app = express();
  app.use(
    session({ secret: "synthetic-proxy-session-secret", resave: false, saveUninitialized: false })
  );
  app.use("/api", installationRoutes(store));
  const backend = createServer(app);
  const target = await listen(backend);
  const loaded = await loadConfigFromFile(
    { command: "serve", mode: "development" },
    fileURLToPath(new URL("../../../../client/vite.config.ts", import.meta.url))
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
  const frontend = createServer((request, response) =>
    vite.middlewares(request, response, () => {
      response.statusCode = 404;
      response.end();
    })
  );
  try {
    const origin = await listen(frontend);
    const unlock = await fetch(`${origin}/api/installation/unlock`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    });
    expect(unlock.status, JSON.stringify(await unlock.clone().json())).toBe(200);
    const { csrfToken } = (await unlock.json()) as { csrfToken: string };
    const cookie = unlock.headers.get("set-cookie")?.split(";")[0];
    expect(cookie).toBeTruthy();
    const headers = { Origin: origin, Cookie: cookie!, "X-Installation-CSRF": csrfToken };
    const report = await fetch(`${origin}/api/installation/database`, { method: "POST", headers });
    expect(report.status).toBe(200);
    const rejectedHeaders: Record<string, string>[] = [
      { Origin: "https://attacker.invalid", "X-Forwarded-Host": "attacker.invalid" },
      { "Sec-Fetch-Site": "cross-site" },
    ];
    for (const overrides of rejectedHeaders) {
      const denied = await fetch(`${origin}/api/installation/database`, {
        method: "POST",
        headers: { ...headers, ...overrides },
      });
      expect(denied.status).toBe(403);
      expect(await denied.json()).toMatchObject({ code: "installation_origin" });
    }
    expect(diagnose).toHaveBeenCalledTimes(1);
  } finally {
    await Promise.all([close(frontend), close(backend), vite.close()]);
    await rm(directory, { recursive: true, force: true });
    vi.unstubAllEnvs();
  }
}, 20_000);
