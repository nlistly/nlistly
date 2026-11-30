import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("Application-only deployment packaging", () => {
  it("keeps the Compose-only runtime env file out of the image and dotenv", () => {
    const dockerIgnore = readFileSync(
      new URL("../../../../.dockerignore", import.meta.url),
      "utf8"
    );
    const dockerfile = readFileSync(new URL("../../../../Dockerfile", import.meta.url), "utf8");
    const compose = readFileSync(
      new URL("../../../../docker-compose.yml", import.meta.url),
      "utf8"
    );
    expect(dockerIgnore.split(/\r?\n/)).toContain(".env");
    expect(dockerfile).not.toMatch(/^COPY\s+.*\.env/m);
    expect(compose).toMatch(
      /^\s+env_file:\s*\r?\n\s+- path: \.\/\.env\s*\r?\n\s+required: true[ \t]*\r?$/m
    );
    expect(compose).not.toMatch(/^\s+volumes:/m);
  });
});
