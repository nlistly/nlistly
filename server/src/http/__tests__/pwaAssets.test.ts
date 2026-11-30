import { mkdir, mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import request from "supertest";
import { afterEach, expect, it, vi } from "vitest";
import { createApp } from "../app.js";
import { delegatedSdgScopeFixture } from "../../__tests__/fixtures/organisationScope.js";

vi.mock("../../db/index.js", () => ({ db: undefined, checkDatabase: async () => false }));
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

it("serves update-sensitive PWA assets without caching or MIME sniffing", async () => {
  const directory = await mkdtemp(join(tmpdir(), "nlistly-pwa-assets-"));
  try {
    await writeFile(join(directory, "sw.js"), "self.addEventListener('push', () => {});\n");
    await writeFile(
      join(directory, "manifest.webmanifest"),
      JSON.stringify({ name: "Fictional owned PWA" })
    );
    await writeFile(join(directory, "index.html"), "<title>Owned application shell</title>");
    build.directory = directory;
    const app = createApp({ organisationStore: delegatedSdgScopeFixture() });
    const worker = await request(app).get("/sw.js").expect(200);
    expect(worker.headers["content-type"]).toMatch(/javascript/);
    expect(worker.headers["cache-control"]).toBe("no-store");
    expect(worker.headers["service-worker-allowed"]).toBe("/");
    expect(worker.headers["x-content-type-options"]).toBe("nosniff");
    const manifest = await request(app).get("/manifest.webmanifest").expect(200);
    expect(manifest.headers["content-type"]).toMatch(/application\/manifest\+json/);
    expect(manifest.headers["cache-control"]).toBe("no-store");
    expect(manifest.headers["x-content-type-options"]).toBe("nosniff");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("opens notification deep links from the default build directory with hidden ancestors", async () => {
  const directory = await mkdtemp(join(tmpdir(), "nlistly-pwa-deep-links-"));
  try {
    const client = join(directory, ".owned-build", "client", "dist");
    await mkdir(client, { recursive: true });
    await writeFile(join(client, "index.html"), "<title>Owned notification landing shell</title>");
    build.directory = client;
    const app = createApp({ organisationStore: delegatedSdgScopeFixture() });
    const response = await request(app).get("/interviews/42").expect(200);
    expect(response.headers["content-type"]).toMatch(/text\/html/);
    expect(response.text).toContain("Owned notification landing shell");
    const unknownApi = await request(app).get("/api/owned-unknown-route").expect(404);
    expect(unknownApi.text).not.toContain("Owned notification landing shell");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("keeps API routes available without a client build", async () => {
  const directory = await mkdtemp(join(tmpdir(), "nlistly-no-client-build-"));
  try {
    build.directory = join(directory, "client", "dist");
    const app = createApp({ organisationStore: delegatedSdgScopeFixture() });
    await request(app).get("/interviews/42").expect(404);
    await request(app).get("/api/live").expect(200);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
