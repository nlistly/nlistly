import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const require = createRequire(import.meta.url);
const serverRoot = fileURLToPath(new URL("../../../", import.meta.url));
const repositoryRoot = fileURLToPath(new URL("../../../../", import.meta.url));

it("builds production modules without tests, fixtures or stale output while preserving test typechecking", () => {
  const directory = mkdtempSync(join(tmpdir(), "production-build-"));
  const server = join(directory, "server");
  const home = join(directory, "home");
  const temporary = join(directory, "tmp");
  const bin = join(directory, "node_modules", ".bin");
  const write = (relative: string, source: string) => {
    const target = join(directory, relative);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, source);
  };
  try {
    mkdirSync(server);
    mkdirSync(home);
    mkdirSync(temporary);
    mkdirSync(bin, { recursive: true });
    write("package.json", JSON.stringify({ private: true, workspaces: ["server"] }));
    copyFileSync(join(repositoryRoot, "tsconfig.base.json"), join(directory, "tsconfig.base.json"));
    for (const name of ["package.json", "tsconfig.json", "tsconfig.build.json"]) {
      if (existsSync(join(serverRoot, name)))
        copyFileSync(join(serverRoot, name), join(server, name));
    }
    const compiler = require.resolve("typescript/bin/tsc");
    symlinkSync(compiler, join(bin, "tsc"));
    const production = [
      "index",
      "http/app",
      "db/migrate",
      "installation/store",
      "config/deploymentEnvironment",
    ];
    for (const name of production)
      write(`server/src/${name}.ts`, "export const production = true;\n");
    const fixtures = [
      "shipping.test.ts",
      "nested/shipping.spec.ts",
      "__tests__/support.ts",
      "__fixtures__/support.ts",
      "notifications/mail.fixture.ts",
      "__tests__/fixtures/recruitmentTestDatabase.ts",
      "__tests__/fixtures/postgresqlFixture.ts",
    ];
    for (const name of fixtures) write(`server/src/${name}`, "export const fixture = true;\n");
    write("server/dist/stale.test.js", "throw new Error('Stale test must not ship');\n");
    write("server/dist/obsolete.js", "throw new Error('Obsolete output must not survive');\n");
    const env = {
      PATH: process.env.PATH,
      HOME: home,
      TMPDIR: temporary,
      TMP: temporary,
      npm_config_update_notifier: "false",
      npm_config_cache: join(directory, "npm-cache"),
    };
    const build = spawnSync("npm", ["run", "build", "--workspace", "server"], {
      cwd: directory,
      env,
      encoding: "utf8",
      timeout: 20_000,
    });
    expect(build.status, build.stdout + build.stderr).toBe(0);
    const files = readdirSync(join(server, "dist"), { encoding: "utf8", recursive: true })
      .filter((name) => name.endsWith(".js"))
      .map((name) => name.split(sep).join("/"))
      .sort();
    expect(files).toEqual(production.map((name) => `${name}.js`).sort());
    const typecheck = spawnSync(
      process.execPath,
      [compiler, "--noEmit", "--listFilesOnly", "-p", "tsconfig.json"],
      {
        cwd: server,
        env,
        encoding: "utf8",
        timeout: 20_000,
      }
    );
    expect(typecheck.status, typecheck.stdout + typecheck.stderr).toBe(0);
    for (const name of fixtures) expect(typecheck.stdout).toContain(join(server, "src", name));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, 30_000);
