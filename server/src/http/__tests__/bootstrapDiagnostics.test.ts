import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBootstrapDiagnosticsApp } from "../bootstrapDiagnostics.js";

const build = vi.hoisted(() => ({ directory: undefined as string | undefined }));
vi.mock("node:url", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:url")>();
  return {
    ...original,
    fileURLToPath: (...args: Parameters<typeof original.fileURLToPath>) => {
      const path = original.fileURLToPath(...args);
      return path.endsWith("/client/dist") && build.directory ? build.directory : path;
    },
  };
});
afterEach(() => {
  build.directory = undefined;
});

describe("sessionless bootstrap diagnostics", () => {
  it("serves the trusted built SPA and assets, including from a dot-directory, without masking API failures", async () => {
    const directory = await mkdtemp(join(tmpdir(), "bootstrap-static-"));
    const dist = join(directory, ".build", "client", "dist");
    await mkdir(join(dist, "assets"), { recursive: true });
    await writeFile(
      join(dist, "index.html"),
      '<!doctype html><div id="app">built SPA fixture</div>'
    );
    await writeFile(join(dist, "assets", "setup.js"), "/* built asset fixture */");
    try {
      build.directory = dist;
      const app = createBootstrapDiagnosticsApp({});
      for (const path of ["/", "/setup", "/login"]) {
        const response = await request(app).get(path);
        expect(response.status).toBe(200);
        expect(response.text).toContain("built SPA fixture");
      }
      expect((await request(app).get("/assets/setup.js")).text).toContain("built asset fixture");
      for (const path of ["/api", "/api/unknown", "/API/unknown"]) {
        const response = await request(app).get(path);
        expect(response.status).toBe(503);
        expect(response.body.code).toBe("configuration_required");
        expect(response.text).not.toContain("built SPA fixture");
      }
      build.directory = join(directory, "missing", "client", "dist");
      const withoutBuild = createBootstrapDiagnosticsApp({});
      expect((await request(withoutBuild).get("/setup")).status).toBe(404);
      expect((await request(withoutBuild).get("/api/live")).status).toBe(200);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("refuses every protected operation before body parsing, even with retained cookies and bearer tokens", async () => {
    const app = createBootstrapDiagnosticsApp({
      DATABASE_URL: "secret-invalid-url",
      INSTALLATION_TOKEN: "synthetic-installation-token-32-chars",
    });
    for (const path of [
      "/api/installation/unlock",
      "/api/installation/verify",
      "/api/installation/initialize",
      "/api/auth/login",
      "/api/data-transfer/export",
    ]) {
      const response = await request(app)
        .post(path)
        .set("Cookie", "connect.sid=retained")
        .set("Authorization", "Bearer retained")
        .set("Content-Type", "application/json")
        .send("{invalid json");
      expect(response.status).toBe(503);
      expect(response.headers["set-cookie"]).toBeUndefined();
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.body).toMatchObject({
        code: "configuration_required",
        configuration: { canUnlock: false },
      });
      expect(response.text).not.toContain("secret-invalid-url");
      expect(response.headers["x-powered-by"]).toBeUndefined();
    }
  });
});
