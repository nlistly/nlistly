import { spawn } from "node:child_process";
import { createECDH } from "node:crypto";
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { installationConfigurationKeys } from "@nlistly/shared";
import { describe, expect, it } from "vitest";
import { bootConfigurationIssues, configurationIssues } from "../configuration.js";

const valid = {
  NODE_ENV: "production",
  DATABASE_URL: "postgresql://fixture:***@db.invalid/fixture",
  SESSION_SECRET: "synthetic-session-secret",
  LDAP_URL: "ldaps://directory.invalid:636",
  LDAP_BASE_DN: "dc=fixture,dc=invalid",
  INSTALLATION_TOKEN: "synthetic-installation-token-32-chars",
};
const separate = {
  ...valid,
  DATABASE_URL: undefined,
  DATABASE_HOST: "db.invalid",
  DATABASE_PORT: "5432",
  DATABASE_NAME: "fixture",
  DATABASE_USERNAME: "fixture-user",
  DATABASE_PASSWORD: "synthetic-password",
};

const fixturePair = createECDH("prime256v1");
fixturePair.setPrivateKey(Buffer.alloc(32, 1));
const push = {
  PUSH_ENABLED: "true",
  PUSH_APP_URL: "https://nlistly.invalid",
  PUSH_VAPID_SUBJECT: "mailto:push@support.invalid",
  PUSH_VAPID_PUBLIC_KEY: fixturePair.getPublicKey().toString("base64url"),
  PUSH_VAPID_PRIVATE_KEY: Buffer.alloc(32, 1).toString("base64url"),
};
const pushKeys = Object.keys(push) as Array<keyof typeof push>;

describe("public-safe environment configuration", () => {
  it.each(pushKeys)(
    "exposes only the invalid %s setting name at boot and in public diagnostics",
    (key) => {
      const environment = { ...valid, ...push, [key]: "synthetic-private-invalid-value" };
      const expected = [{ key, reason: "invalid" }];
      expect(bootConfigurationIssues(environment)).toEqual(expected);
      expect(configurationIssues(environment)).toEqual(expected);
      expect(installationConfigurationKeys).toContain(key);
      expect(JSON.stringify(configurationIssues(environment))).not.toContain("synthetic-private");
    }
  );

  it.each([undefined, "", "false"])(
    "does not require push credentials or email configuration when disabled (%j)",
    (enabled) => {
      const environment = {
        ...valid,
        PUSH_ENABLED: enabled,
        PUSH_APP_URL: "synthetic-unused-invalid-url",
        PUSH_VAPID_PRIVATE_KEY: "synthetic-unused-invalid-key",
      };
      expect(bootConfigurationIssues(environment)).toEqual([]);
      expect(configurationIssues(environment)).toEqual([]);
    }
  );

  it("accepts valid explicit push configuration independently of all email settings", () => {
    expect(bootConfigurationIssues({ ...valid, ...push })).toEqual([]);
    expect(configurationIssues({ ...valid, ...push, EMAIL_MODE: "invalid-unused" })).toEqual([]);
  });

  it.each([
    "PUSH_APP_URL",
    "PUSH_VAPID_SUBJECT",
    "PUSH_VAPID_PRIVATE_KEY",
    "PUSH_VAPID_PUBLIC_KEY",
  ] as const)("reports an absent enabled-push %s without exposing credentials", (key) => {
    expect(bootConfigurationIssues({ ...valid, ...push, [key]: "" })).toEqual([
      { key, reason: "invalid" },
    ]);
  });

  it("accepts explicit separate PostgreSQL settings without a connection URL", () => {
    expect(configurationIssues(separate)).toEqual([]);
    expect(bootConfigurationIssues(separate)).toEqual([]);
  });
  it.each(["DATABASE_HOST", "DATABASE_NAME", "DATABASE_USERNAME", "DATABASE_PASSWORD"])(
    "reports an absent %s without falling back to driver defaults",
    (key) => {
      expect(configurationIssues({ ...separate, [key]: "" })).toEqual([{ key, reason: "missing" }]);
    }
  );
  it.each([undefined, ""])(
    "defaults an absent database port without making it required",
    (port) => {
      expect(configurationIssues({ ...separate, DATABASE_PORT: port })).toEqual([]);
    }
  );
  it.each(["0", "65536", "-1", "1e3", " 5432", "5432 ", "1.0", "invalid"])(
    "rejects an invalid separate port %j",
    (port) => {
      expect(configurationIssues({ ...separate, DATABASE_PORT: port })).toEqual([
        { key: "DATABASE_PORT", reason: "invalid" },
      ]);
    }
  );
  it.each(["127.0.0.1", "::1", "db.invalid", "nlistly-db"])(
    "accepts an explicit network host %s",
    (host) => {
      expect(configurationIssues({ ...separate, DATABASE_HOST: host })).toEqual([]);
    }
  );
  it.each([
    "postgres://db.invalid",
    "db.invalid:5432",
    "user@db.invalid",
    "db.invalid/other",
    " db.invalid",
    "[::1]",
  ])("rejects a URL or malformed separate host %j", (host) => {
    expect(configurationIssues({ ...separate, DATABASE_HOST: host })).toEqual([
      { key: "DATABASE_HOST", reason: "invalid" },
    ]);
  });
  it("preserves whitespace passwords and never serializes separate credentials", () => {
    expect(configurationIssues({ ...separate, DATABASE_PASSWORD: "  " })).toEqual([]);
    const issues = configurationIssues({
      ...separate,
      DATABASE_PASSWORD: "synthetic-private\0password",
    });
    expect(issues).toEqual([{ key: "DATABASE_PASSWORD", reason: "invalid" }]);
    expect(JSON.stringify(issues)).not.toContain("synthetic-private");
  });
  it("rejects mixed URL/component configuration rather than silently selecting a target", () => {
    expect(configurationIssues({ ...separate, DATABASE_URL: valid.DATABASE_URL })).toEqual([
      { key: "DATABASE_URL", reason: "invalid" },
    ]);
    expect(configurationIssues({ ...valid, DATABASE_HOST: "other.invalid" })).toEqual([
      { key: "DATABASE_URL", reason: "invalid" },
    ]);
    expect(
      configurationIssues({
        ...valid,
        DATABASE_HOST: "",
        DATABASE_PORT: "",
        DATABASE_NAME: "",
        DATABASE_USERNAME: "",
        DATABASE_PASSWORD: "",
      })
    ).toEqual([]);
  });
  it("identifies missing separate settings when no database mode is configured", () => {
    expect(configurationIssues({ ...valid, DATABASE_URL: "" })).toEqual([
      { key: "DATABASE_HOST", reason: "missing" },
      { key: "DATABASE_NAME", reason: "missing" },
      { key: "DATABASE_USERNAME", reason: "missing" },
      { key: "DATABASE_PASSWORD", reason: "missing" },
    ]);
  });
  it.each([
    "not-a-url",
    "mysql://fixture@db.invalid/fixture",
    "postgresql:///fixture",
    "postgresql://db.invalid",
    "postgresql://db.invalid/",
    "postgresql://db.invalid/%20",
    "postgresql://db.invalid/fixture/other",
    "postgresql://db.invalid:bad/fixture",
    "postgresql://bad%ZZ:***@db.invalid/fixture",
    "postgresql://bad%ZZ/fixture",
  ])("rejects malformed DATABASE_URL without returning its value: %s", (value) => {
    expect(configurationIssues({ ...valid, DATABASE_URL: value })).toEqual([
      { key: "DATABASE_URL", reason: "invalid" },
    ]);
  });
  it.each(["postgres:", "postgresql:"])(
    "accepts the %s PostgreSQL connection scheme",
    (protocol) => {
      expect(
        configurationIssues({
          ...valid,
          DATABASE_URL: `${protocol}//fixture:***@db.invalid:5432/fixture`,
        })
      ).toEqual([]);
    }
  );
  it.each(["https://directory.invalid", "ldap:///", "not-a-url", "ldap://directory.invalid:bad"])(
    "rejects malformed LDAP_URL: %s",
    (value) => {
      expect(configurationIssues({ ...valid, LDAP_URL: value })).toEqual([
        { key: "LDAP_URL", reason: "invalid" },
      ]);
    }
  );
  it.each(["short", "x".repeat(513)])(
    "reports invalid installation tokens without making them boot-critical",
    (token) => {
      expect(configurationIssues({ ...valid, INSTALLATION_TOKEN: token })).toEqual([
        { key: "INSTALLATION_TOKEN", reason: "invalid" },
      ]);
      expect(bootConfigurationIssues({ ...valid, INSTALLATION_TOKEN: token })).toEqual([]);
    }
  );
  it("requires production secrets and explicit directory configuration, but keeps the development secret policy", () => {
    expect(bootConfigurationIssues({ ...valid, SESSION_SECRET: "  ", LDAP_BASE_DN: " " })).toEqual([
      { key: "SESSION_SECRET", reason: "missing" },
      { key: "LDAP_BASE_DN", reason: "missing" },
    ]);
    expect(
      bootConfigurationIssues({
        ...valid,
        NODE_ENV: "development",
        SESSION_SECRET: "",
        INSTALLATION_TOKEN: "",
      })
    ).toEqual([]);
    expect(bootConfigurationIssues({ ...valid, INSTALLATION_TOKEN: "" })).toEqual([]);
    expect(configurationIssues(valid)).toEqual([]);
  });
  it("never serializes credentials, URLs, directory bases or unknown environment keys", () => {
    const result = configurationIssues({
      ...valid,
      DATABASE_URL: "secret-db-value",
      LDAP_URL: "secret-directory-value",
      UNRELATED_SECRET: "secret-other-value",
    });
    expect(result).toEqual([
      { key: "DATABASE_URL", reason: "invalid" },
      { key: "LDAP_URL", reason: "invalid" },
    ]);
    expect(JSON.stringify(result)).not.toContain("secret-");
  });
});

describe("invalid push configuration at the actual entry point", () => {
  it("starts only public diagnostics before runtime, pools or outbound connections are imported", async () => {
    const root = fileURLToPath(new URL("../../../../", import.meta.url));
    const snapshot = await mkdtemp(join(tmpdir(), "nlistly-push-boot-"));
    try {
      for (const relative of [
        "server/src/index.ts",
        "server/src/config/configuration.ts",
        "server/src/http/bootstrapDiagnostics.ts",
        "server/src/auth/samlConfiguration.ts",
        "server/src/push/config.ts",
      ]) {
        await mkdir(dirname(join(snapshot, relative)), { recursive: true });
        await cp(join(root, relative), join(snapshot, relative));
      }
      await writeFile(join(snapshot, "server/package.json"), '{"type":"module"}');
      await writeFile(join(snapshot, ".env"), "");
      await symlink(join(root, "node_modules"), join(snapshot, "node_modules"));
      await writeFile(
        join(snapshot, "guard.mjs"),
        `
import { registerHooks } from "node:module";
import net from "node:net";
const original = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : args[0];
  const path = typeof options === "string" ? options : options?.path;
  if (typeof path === "string" && path.startsWith(process.env.TMPDIR + "/tsx-") && path.endsWith("/" + process.ppid + ".pipe")) return original.apply(this, args);
  process.stderr.write("OUTBOUND_CONNECTION_ATTEMPT\\n");
  throw new Error("Outbound connection refused by fixture");
};
registerHooks({ resolve(specifier, context, nextResolve) {
  if (/(?:^|\\/)(?:runtime|app)\\.(?:js|ts)$|(?:^|\\/)db\\/|^(?:pg|web-push|ldapauth-fork|ldapjs|express-session)$/.test(specifier)) {
    process.stderr.write("HEAVY_IMPORT_ATTEMPT\\n");
    throw new Error("Runtime dependency refused by fixture");
  }
  return nextResolve(specifier, context);
}});
`
      );
      const reservation = createServer();
      await new Promise<void>((resolve) => reservation.listen(0, "127.0.0.1", resolve));
      const port = (reservation.address() as { port: number }).port;
      await new Promise<void>((resolve) => reservation.close(() => resolve()));
      const child = spawn(
        process.execPath,
        [
          "--import",
          join(root, "node_modules/tsx/dist/loader.mjs"),
          "--import",
          join(snapshot, "guard.mjs"),
          join(snapshot, "server/src/index.ts"),
        ],
        {
          cwd: snapshot,
          env: {
            PATH: process.env.PATH,
            HOME: snapshot,
            TMPDIR: snapshot,
            ...valid,
            PORT: String(port),
            SERVE_CLIENT: "false",
            PUSH_ENABLED: "true",
            PUSH_APP_URL: "synthetic-private-invalid-url",
          },
          stdio: ["ignore", "pipe", "pipe"],
        }
      );
      let output = "";
      child.stdout.on("data", (chunk) => {
        output += String(chunk);
      });
      child.stderr.on("data", (chunk) => {
        output += String(chunk);
      });
      const exited = new Promise<number | null>((resolve) => child.once("exit", resolve));
      const base = `http://127.0.0.1:${port}`;
      let exit: number | null | "timeout" = null;
      try {
        const started = performance.now();
        let live = false;
        while (!live && performance.now() - started < 4500 && child.exitCode === null) {
          try {
            live =
              (await fetch(`${base}/api/live`, { signal: AbortSignal.timeout(200) })).status ===
              200;
          } catch {}
          if (!live) await new Promise((resolve) => setTimeout(resolve, 25));
        }
        expect(live, "invalid push must reach diagnostics without loading the runtime").toBe(true);
        const status = await fetch(`${base}/api/installation`);
        expect(status.status).toBe(200);
        expect(status.headers.get("set-cookie")).toBeNull();
        expect(status.headers.get("cache-control")).toBe("no-store");
        expect(await status.json()).toEqual({
          state: "unavailable",
          configuration: { issues: [{ key: "PUSH_APP_URL", reason: "invalid" }], canUnlock: false },
        });
        expect((await fetch(`${base}/api/health`)).status).toBe(503);
        for (const path of ["/api/auth/login", "/api/installation/unlock", "/api/employees"]) {
          const refused = await fetch(`${base}${path}`, { method: "POST" });
          expect(refused.status).toBe(503);
          expect(refused.headers.get("set-cookie")).toBeNull();
          expect(await refused.json()).toMatchObject({ code: "configuration_required" });
        }
        expect(output).not.toMatch(
          /HEAVY_IMPORT_ATTEMPT|OUTBOUND_CONNECTION_ATTEMPT|synthetic-private|secret|db\.invalid/
        );
      } finally {
        child.kill("SIGTERM");
        exit = await Promise.race([
          exited,
          new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), 3000).unref()),
        ]);
        if (exit === "timeout") {
          child.kill("SIGKILL");
          await exited;
        }
      }
      expect(exit, "diagnostics listener must shut down cleanly").toBe(0);
    } finally {
      await rm(snapshot, { recursive: true, force: true });
    }
  }, 15000);
});
