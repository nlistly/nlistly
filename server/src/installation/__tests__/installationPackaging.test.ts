import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { materializeDeploymentEnvironment } from "../../config/deploymentEnvironment.js";

const read = (path: string) =>
  readFileSync(new URL(`../../../../${path}`, import.meta.url), "utf8");
describe("production installation packaging", () => {
  it("ships the checked-in clean-install baseline and uses liveness for the waiting container", () => {
    const dockerfile = read("Dockerfile");
    expect(dockerfile).toContain("/app/server/installation ./server/installation");
    expect(dockerfile).toContain("/app/server/drizzle-postgresql ./server/drizzle-postgresql");
    expect(dockerfile).toContain("http://127.0.0.1:3000/api/live");
    expect(read("server/installation/baseline.sql")).toContain("CREATE TABLE");
    expect(JSON.parse(read("server/installation/manifest.json"))).toBeTypeOf("object");
    expect(JSON.parse(read("server/installation/manifest.json"))).toMatchObject({
      format: 2,
      dialect: "postgresql",
    });
  });
  it("materialises the deployment-supplied installation token in a private environment file", () => {
    const directory = mkdtempSync(join(tmpdir(), "installation-packaging-"));
    try {
      const target = join(directory, "runtime.env");
      materializeDeploymentEnvironment({ INSTALLATION_TOKEN: "synthetic-operator-token" }, target);
      expect(readFileSync(target, "utf8")).toContain(
        'INSTALLATION_TOKEN="synthetic-operator-token"'
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
    expect(read(".env.example")).toContain("INSTALLATION_TOKEN=");
  });
});
