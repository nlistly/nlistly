import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "dotenv";
import { materializeDeploymentEnvironment } from "../deploymentEnvironment.js";
import { readEmailConfig } from "../../notifications/transport.js";
import { readPushConfig } from "../../push/config.js";

const pushKeys = [
  "PUSH_ENABLED",
  "PUSH_APP_URL",
  "PUSH_VAPID_SUBJECT",
  "PUSH_VAPID_PUBLIC_KEY",
  "PUSH_VAPID_PRIVATE_KEY",
] as const;

const materializer = fileURLToPath(new URL("../deploymentEnvironment.ts", import.meta.url));
const directories: string[] = [];
function scratch() {
  const directory = mkdtempSync(join(tmpdir(), "deployment-environment-"));
  directories.push(directory);
  return directory;
}
function run(directory: string, values: Record<string, string>, args: string[] = []) {
  // Deliberately no inherited secrets, NODE_OPTIONS/preload, .env or services.
  return spawnSync(process.execPath, [materializer, ...args], {
    cwd: directory,
    encoding: "utf8",
    timeout: 10000,
    env: { PATH: process.env.PATH, HOME: directory, TMPDIR: directory, ...values },
  });
}
function compose(
  directory: string,
  manifest = readFileSync(new URL("../../../../docker-compose.yml", import.meta.url), "utf8")
) {
  writeFileSync(join(directory, "compose.yml"), manifest);
  const result = spawnSync(
    "docker",
    [
      "compose",
      "--project-directory",
      directory,
      "--env-file",
      join(directory, ".env"),
      "-p",
      "fictional-deployment-environment",
      "-f",
      join(directory, "compose.yml"),
      "config",
      "--format",
      "json",
    ],
    {
      cwd: directory,
      encoding: "utf8",
      timeout: 20000,
      env: { PATH: process.env.PATH, HOME: directory, COMPOSE_DISABLE_ENV_FILE: "1" },
    }
  );
  expect(
    result.error?.message,
    "Compose CLI must be installed for the explicit parser gate"
  ).toBeUndefined();
  expect(result.status, "Compose config exit status (output deliberately withheld)").toBe(0);
  expect(result.stderr.length, "Compose must not warn or print values").toBe(0);
  return JSON.parse(result.stdout) as {
    services: {
      nlistly: {
        environment: Record<string, string>;
        ports: Array<{ host_ip?: string; target: number; published: string }>;
      };
    };
  };
}
function assertExact(actual: Record<string, string>, expected: Record<string, string>) {
  for (const [key, value] of Object.entries(expected))
    expect(actual[key] === value, `exact value for ${key}`).toBe(true);
}
function composeEnvironment(model: ReturnType<typeof compose>) {
  return Object.fromEntries(
    Object.entries(model.services.nlistly.environment).map(([key, value]) => [
      key,
      value.replace(/\$\$/g, "$"),
    ])
  );
}
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

describe("Deployment environment materializer", () => {
  it.each(["missing", "empty"])(
    "keeps push disabled and omits optional push overrides for %s deployment settings",
    (setting) => {
      const directory = scratch();
      const values =
        setting === "empty" ? Object.fromEntries(pushKeys.map((key) => [key, ""])) : {};
      const result = run(directory, values);
      expect(result.status).toBe(0);
      expect(result.stdout.length).toBe(0);
      expect(result.stderr.length).toBe(0);
      const actual = composeEnvironment(compose(directory));
      assertExact(actual, { PUSH_ENABLED: "false" });
      for (const key of pushKeys.slice(1))
        expect(Object.hasOwn(actual, key), `omit empty ${key}`).toBe(false);
      expect(readPushConfig(actual)).toEqual({ enabled: false });
      expect(statSync(join(directory, ".env")).mode & 0o777).toBe(0o600);
    }
  );

  it("roundtrips all allowlisted push values literally through Compose without execution or disclosure", () => {
    const directory = scratch();
    // Deliberately not usable VAPID credentials: serialization must not normalize
    // data, even when startup validation will reject the supplied configuration.
    const literal =
      "\t  synthetic 'single' \"double\" $HOME ${MISSING:?never-expanded} $$ \\tail\n\r café 世界 🙂  ";
    const attack = `$(touch ${join(directory, "executed-dollar")}) \`touch ${join(directory, "executed-backtick")}\``;
    const values = Object.fromEntries(pushKeys.map((key) => [key, literal + attack]));
    const result = run(directory, { ...values, PUSH_UNKNOWN: "synthetic-not-for-export" });
    expect(result.status).toBe(0);
    expect(result.stdout.length).toBe(0);
    expect(result.stderr.length).toBe(0);
    const model = compose(directory);
    assertExact(
      model.services.nlistly.environment,
      Object.fromEntries(
        Object.entries(values).map(([key, value]) => [key, value.replace(/\$/g, () => "$$")])
      )
    );
    assertExact(composeEnvironment(model), values);
    expect(Object.hasOwn(model.services.nlistly.environment, "PUSH_UNKNOWN")).toBe(false);
    expect(existsSync(join(directory, "executed-dollar"))).toBe(false);
    expect(existsSync(join(directory, "executed-backtick"))).toBe(false);
    expect(statSync(join(directory, ".env")).mode & 0o777).toBe(0o600);
    expect(readdirSync(directory).sort()).toEqual([".env", "compose.yml"]);
  });

  it.each(pushKeys)("rejects NUL in %s without writing or leaking the value", (key) => {
    const directory = scratch();
    expect(() =>
      materializeDeploymentEnvironment({ [key]: "synthetic\0private" }, join(directory, ".env"))
    ).toThrow("Invalid deployment environment");
    expect(readdirSync(directory)).toEqual([]);
  });

  it("passes SAML settings and multiline key material through the actual Compose parser", () => {
    const directory = scratch();
    const values = {
      AUTH_PROVIDER: "saml",
      SAML_APP_URL: "https://nlistly.test",
      SAML_SP_ENTITY_ID: "urn:nlistly:test",
      SAML_IDP_ENTITY_ID: "urn:idp:test",
      SAML_ENTRY_POINT: "https://idp.invalid/sso",
      SAML_IDP_CERT: "synthetic-cert\nline-two\n",
      SAML_USERNAME_ATTRIBUTE: "account",
      SAML_SP_PRIVATE_KEY: "synthetic-key\n$literal\n",
      SAML_SP_CERT: "synthetic-sp-cert\n",
    };
    materializeDeploymentEnvironment(values, join(directory, ".env"));
    assertExact(composeEnvironment(compose(directory)), values);
  });
  it("documents disabled push with blank public/private VAPID placeholders in the tracked example", () => {
    const example = readFileSync(new URL("../../../../.env.example", import.meta.url), "utf8");
    const values = parse(example);
    assertExact(values, {
      PUSH_ENABLED: "false",
      PUSH_APP_URL: "",
      PUSH_VAPID_SUBJECT: "",
      PUSH_VAPID_PUBLIC_KEY: "",
      PUSH_VAPID_PRIVATE_KEY: "",
    });
    expect(
      Object.keys(values)
        .filter((key) => key.startsWith("PUSH_"))
        .sort()
    ).toEqual([...pushKeys].sort());
  });

  it("documents only the native database form with a blank password in the tracked example", () => {
    const example = readFileSync(new URL("../../../../.env.example", import.meta.url), "utf8");
    const values = parse(example);
    assertExact(values, {
      DATABASE_HOST: "localhost",
      DATABASE_PORT: "5432",
      DATABASE_NAME: "nlistly",
      DATABASE_USERNAME: "nlistly-service",
      DATABASE_PASSWORD: "",
    });
    expect(
      Object.hasOwn(values, "DATABASE_URL"),
      "the alternative URL must stay commented out"
    ).toBe(false);
    expect(example).toMatch(/^# DATABASE_URL=postgresql:\/\//m);
  });

  it("preserves native database assignments as literal Compose-escaped data without URL encoding", () => {
    const directory = scratch();
    const values = {
      DATABASE_HOST: "127.0.0.1",
      DATABASE_PORT: "15432",
      DATABASE_NAME: "native database",
      DATABASE_USERNAME: "native @service",
      DATABASE_PASSWORD:
        "\t  native @:/?#% 'single' \"double\" $HOME ${MISSING:?never-expanded} $$ \\tail\n\r café 世界 🙂  ",
    };
    const result = run(directory, values);
    expect(result.status).toBe(0);
    expect(result.stdout.length).toBe(0);
    expect(result.stderr.length).toBe(0);
    const assignments = readFileSync(join(directory, ".env"), "utf8").split("\n");
    for (const [key, value] of Object.entries(values).filter(
      ([key]) => key !== "DATABASE_PASSWORD"
    )) {
      expect(assignments.includes(`${key}="${value}"`), `literal assignment for ${key}`).toBe(true);
    }
    const encodedPassword =
      '"\\t  native @:/?#% \'single\' \\"double\\" $$HOME $${MISSING:?never-expanded} $$$$ \\\\tail\\n\\r café 世界 🙂  "';
    expect(
      assignments.includes(`DATABASE_PASSWORD=${encodedPassword}`),
      "exact escaped password assignment"
    ).toBe(true);
    expect(assignments.includes('DATABASE_URL=""'), "no URL is synthesized").toBe(true);
    expect(statSync(join(directory, ".env")).mode & 0o777).toBe(0o600);
    expect(readdirSync(directory)).toEqual([".env"]);
  });

  it.each(["missing", "empty"])(
    "keeps %s database components empty when only a URL is configured",
    (setting) => {
      const directory = scratch();
      const keys = [
        "DATABASE_HOST",
        "DATABASE_PORT",
        "DATABASE_NAME",
        "DATABASE_USERNAME",
        "DATABASE_PASSWORD",
      ];
      const empty = Object.fromEntries(keys.map((key) => [key, ""]));
      const values = {
        ...(setting === "empty" ? empty : {}),
        DATABASE_URL: "postgresql://synthetic:fictional@127.0.0.1:15432/native_test",
      };
      expect(run(directory, values).status).toBe(0);
      assertExact(parse(readFileSync(join(directory, ".env"), "utf8")), {
        ...empty,
        DATABASE_URL: values.DATABASE_URL,
      });
    }
  );

  it.each(["missing", "empty"])(
    "applies disabled email and the application port default for %s settings",
    (setting) => {
      const directory = scratch();
      const emailNames = [
        ...readFileSync(new URL("../../../../.env.example", import.meta.url), "utf8").matchAll(
          /^(EMAIL_[A-Z0-9_]+)=/gm
        ),
      ].map((match) => match[1]!);
      const empty = Object.fromEntries([...emailNames, "PUBLISH_PORT"].map((key) => [key, ""]));
      expect(run(directory, setting === "empty" ? empty : {}).status).toBe(0);
      const content = readFileSync(join(directory, ".env"), "utf8");
      expect(content).toMatch(/^PUBLISH_PORT=8080$/m);
      const env = parse(content); // Plain defaults only; NOT a secret decoder.
      assertExact(env, {
        NODE_ENV: "production",
        PORT: "3000",
        EMAIL_MODE: "disabled",
        EMAIL_APP_URL: "https://nlistly.example",
        EMAIL_CREDENTIAL_SOURCE: "client_secret",
        EMAIL_SMTP_HOST: "smtp.office365.com",
        EMAIL_SMTP_PORT: "587",
        EMAIL_SENDER_NAME: "Nlistly",
        EMAIL_CONNECTION_TIMEOUT_MS: "10000",
        EMAIL_GREETING_TIMEOUT_MS: "10000",
        EMAIL_SOCKET_TIMEOUT_MS: "30000",
      });
      for (const key of [
        "EMAIL_TENANT_ID",
        "EMAIL_CLIENT_ID",
        "EMAIL_CLIENT_SECRET",
        "EMAIL_CERTIFICATE_PRIVATE_KEY",
        "EMAIL_CERTIFICATE_SHA256",
        "EMAIL_SENDER_ADDRESS",
      ])
        expect(Object.hasOwn(env, key), `omit empty ${key}`).toBe(false);
      expect(readEmailConfig(env).mode).toBe("disabled");
    }
  );

  it.each(["PUBLISH_PORT"])(
    "rejects unsafe or out-of-range %s before writing, with no value leak",
    (key) => {
      for (const value of [
        "0",
        "65536",
        "-1",
        "1e3",
        " 8080",
        "8080 ",
        "80\nINJECTED=1",
        "$(touch fictional)",
        "80;false",
        '"80"',
      ]) {
        const directory = scratch();
        const result = run(directory, { [key]: value, SESSION_SECRET: "fictional-do-not-log" });
        expect(result.status, `reject invalid ${key}`).toBe(1);
        expect(result.stdout.length).toBe(0);
        expect(result.stderr).toBe("Deployment environment materialization failed.\n");
        expect(readdirSync(directory)).toEqual([]);
      }
    }
  );

  it("rejects NUL rather than emitting an unusable container environment", () => {
    const directory = scratch();
    expect(() =>
      materializeDeploymentEnvironment(
        { EMAIL_CLIENT_SECRET: "fictional\0hidden" },
        join(directory, ".env")
      )
    ).toThrow("Invalid deployment environment");
    expect(readdirSync(directory)).toEqual([]);
  });

  it.each(["DATABASE_PORT", "DATABASE_PASSWORD"])(
    "rejects NUL in %s without writing or exposing its value",
    (key) => {
      const directory = scratch();
      expect(() =>
        materializeDeploymentEnvironment({ [key]: "synthetic\0private" }, join(directory, ".env"))
      ).toThrow("Invalid deployment environment");
      expect(readdirSync(directory)).toEqual([]);
    }
  );

  it("sets exact 0600 even when the runner has a restrictive umask", () => {
    const directory = scratch();
    const previous = process.umask(0o777);
    try {
      materializeDeploymentEnvironment({}, join(directory, ".env"));
      expect(statSync(join(directory, ".env")).mode & 0o777).toBe(0o600);
    } finally {
      process.umask(previous);
    }
  });

  it("pins internal settings and ignores all non-allowlisted runner variables", () => {
    const directory = scratch();
    const result = run(
      directory,
      {
        NODE_ENV: "development",
        PORT: "9999",
        EMAIL_UNKNOWN: "fictional-not-for-export",
        GITHUB_TOKEN: "fictional-not-for-export",
        PUBLISH_PORT: "18080",
      },
      [join(directory, "explicit.env")]
    );
    expect(result.status).toBe(0);
    const content = readFileSync(join(directory, "explicit.env"), "utf8");
    assertExact(parse(content), { NODE_ENV: "production", PORT: "3000", PUBLISH_PORT: "18080" });
    expect(content).toMatch(/^PUBLISH_PORT=18080$/m);
    expect(content.includes("fictional-not-for-export")).toBe(false);
    expect(readdirSync(directory)).toEqual(["explicit.env"]);
  });

  it("atomically replaces an old destination symlink without touching its target", () => {
    const directory = scratch();
    const protectedFile = join(directory, "untouched");
    writeFileSync(protectedFile, "fictional-untouched");
    symlinkSync(protectedFile, join(directory, ".env"));
    expect(run(directory, {}).status).toBe(0);
    expect(readFileSync(protectedFile, "utf8") === "fictional-untouched").toBe(true);
    expect(statSync(join(directory, ".env")).mode & 0o777).toBe(0o600);
    expect(readdirSync(directory)).toEqual([".env", "untouched"]);
  });

  it("reports filesystem failures without paths or values and removes its temporary file", () => {
    const directory = scratch();
    const target = join(directory, "destination");
    mkdirSync(target);
    const result = run(directory, { SESSION_SECRET: "fictional-do-not-log" }, [target]);
    expect(result.status).toBe(1);
    expect(result.stdout.length).toBe(0);
    expect(result.stderr).toBe("Deployment environment materialization failed.\n");
    expect(readdirSync(directory)).toEqual(["destination"]);
  });

  it("writes only a private Compose file without logging or evaluating input", () => {
    const directory = scratch();
    const attack = `literal $(touch ${join(directory, "executed-dollar")}) \`touch ${join(directory, "executed-backtick")}\` $HOME \${UNSET} $$ 'apostrophe' "quote" \\n \\r \\t \\\\tail\\`;
    const result = run(directory, { SESSION_SECRET: attack, EMAIL_CLIENT_SECRET: attack });
    expect(result.status, "materializer must execute successfully").toBe(0);
    expect(result.stdout.length, "never print environment values").toBe(0);
    expect(result.stderr.length, "never print environment values").toBe(0);
    expect(statSync(join(directory, ".env")).mode & 0o777).toBe(0o600);
    expect(readdirSync(directory)).toEqual([".env"]);
    expect(existsSync(join(directory, "executed-dollar"))).toBe(false);
    expect(existsSync(join(directory, "executed-backtick"))).toBe(false);
  });
});

describe.runIf(process.env.RUN_DEPLOYMENT_COMPOSE_TESTS === "1")("Actual Compose parser", () => {
  it.each([
    { setting: "missing", port: undefined, published: "8080", token: undefined },
    { setting: "empty", port: "", published: "8080", token: "" },
    {
      setting: "supplied",
      port: "18443",
      published: "18443",
      token: "synthetic-operator-supplied-setup-token",
    },
  ])("uses the shipped loopback binding and installer token with $setting settings", (settings) => {
    const directory = scratch();
    const values = [
      "NODE_ENV=development",
      "PORT=4545",
      ...(settings.port === undefined ? [] : [`PUBLISH_PORT=${settings.port}`]),
      ...(settings.token === undefined ? [] : [`INSTALLATION_TOKEN=${settings.token}`]),
    ];
    writeFileSync(join(directory, ".env"), values.join("\n") + "\n", { mode: 0o600 });

    const service = compose(directory).services.nlistly;
    expect(service.ports).toEqual([
      expect.objectContaining({
        host_ip: "127.0.0.1",
        published: settings.published,
        target: 3000,
      }),
    ]);
    assertExact(service.environment, { NODE_ENV: "production", PORT: "3000" });
    expect(service.environment.INSTALLATION_TOKEN === settings.token).toBe(true);
  });

  it("preserves operator single-quoted native passwords in both dotenv and Compose", () => {
    const directory = scratch();
    const password = "  literal $HOME ${MISSING:?never-expanded} $$ # with spaces  ";
    const content = [
      "DATABASE_HOST=127.0.0.1",
      "DATABASE_PORT=15432",
      "DATABASE_NAME=nlistly_test",
      "DATABASE_USERNAME=synthetic",
      `DATABASE_PASSWORD='${password}'`,
      "",
    ].join("\n");
    writeFileSync(join(directory, ".env"), content, { mode: 0o600 });
    assertExact(parse(content), { DATABASE_PASSWORD: password });
    const model = compose(directory);
    assertExact(model.services.nlistly.environment, {
      DATABASE_PASSWORD: password.replace(/\$/g, () => "$$"),
    });
    assertExact(composeEnvironment(model), { DATABASE_PASSWORD: password });
  });

  it.each(["missing", "empty", "explicit"])(
    "roundtrips native database fields and the exact raw password with %s port",
    (setting) => {
      const directory = scratch();
      const values: Record<string, string> = {
        DATABASE_HOST: "127.0.0.1",
        DATABASE_NAME: "native database",
        DATABASE_USERNAME: "native @service",
        DATABASE_PASSWORD:
          "\t  native @:/?#% 'single' \"double\" $HOME ${MISSING:?never-expanded} $$ \\tail\n\r café 世界 🙂  ",
        ...(setting === "missing" ? {} : { DATABASE_PORT: setting === "empty" ? "" : "15432" }),
      };
      const result = run(directory, values);
      expect(result.status).toBe(0);
      expect(result.stdout.length).toBe(0);
      expect(result.stderr.length).toBe(0);
      const expected = { DATABASE_URL: "", DATABASE_PORT: "", ...values };
      const model = compose(directory);
      // Check Compose's escaped canonical output before decoding its output-only
      // dollar layer, so a normalization bug cannot hide a changed password.
      assertExact(
        model.services.nlistly.environment,
        Object.fromEntries(
          Object.entries(expected).map(([key, value]) => [key, value.replace(/\$/g, () => "$$")])
        )
      );
      assertExact(composeEnvironment(model), expected);
      expect(readdirSync(directory).sort()).toEqual([".env", "compose.yml"]);
    }
  );

  it.each(["missing", "empty"])(
    "preserves port and readEmailConfig defaults for %s optional values",
    (setting) => {
      const directory = scratch();
      const values: Record<string, string> =
        setting === "empty"
          ? {
              PUBLISH_PORT: "",
              EMAIL_MODE: "",
              EMAIL_APP_URL: "",
              EMAIL_CREDENTIAL_SOURCE: "",
              EMAIL_SMTP_HOST: "",
              EMAIL_SMTP_PORT: "",
              EMAIL_SENDER_NAME: "",
              EMAIL_CONNECTION_TIMEOUT_MS: "",
              EMAIL_GREETING_TIMEOUT_MS: "",
              EMAIL_SOCKET_TIMEOUT_MS: "",
            }
          : {};
      expect(run(directory, values).status).toBe(0);
      const model = compose(directory);
      const actual = composeEnvironment(model);
      expect(model.services.nlistly.ports).toEqual([
        expect.objectContaining({ published: "8080", target: 3000 }),
      ]);
      assertExact(actual, { NODE_ENV: "production", PORT: "3000", TRUST_PROXY: "" });
      expect(readEmailConfig(actual).mode).toBe("disabled");
      const live = readEmailConfig({
        ...actual,
        EMAIL_MODE: "live",
        EMAIL_TENANT_ID: "11111111-1111-1111-1111-111111111111",
        EMAIL_CLIENT_ID: "22222222-2222-2222-2222-222222222222",
        EMAIL_CLIENT_SECRET: "fictional-secret",
        EMAIL_SENDER_ADDRESS: "sender@fictional.example",
      });
      expect(live.port).toBe(587);
      expect(live.senderName).toBe("Nlistly");
      expect(live.credentialSource).toBe("client_secret");
      expect([live.connectionTimeout, live.greetingTimeout, live.socketTimeout]).toEqual([
        10000, 10000, 30000,
      ]);
    }
  );

  it("preserves literal control characters and Unicode without treating .env as shell or dotenv", () => {
    const directory = scratch();
    const value =
      Array.from({ length: 127 }, (_, index) => String.fromCharCode(index + 1)).join("") +
      " café 世界 🙂 \\u1234 $HOME \${MISSING:?never-expanded}\nEOF\n$(touch fictional) `touch fictional` ";
    const result = run(directory, { EMAIL_CLIENT_SECRET: value });
    expect(result.status).toBe(0);
    expect(result.stdout.length).toBe(0);
    expect(result.stderr.length).toBe(0);
    const canonical = compose(directory).services.nlistly.environment;
    expect(
      canonical.EMAIL_CLIENT_SECRET === value.replace(/\$/g, () => "$$"),
      "exact canonical literal corpus"
    ).toBe(true);
    const parsedByDotenv = parse(readFileSync(join(directory, ".env"), "utf8"));
    expect(
      parsedByDotenv.EMAIL_CLIENT_SECRET === value,
      "Compose serializer is deliberately NOT dotenv's format"
    ).toBe(false);
    expect(readdirSync(directory).sort()).toEqual([".env", "compose.yml"]);
  });

  it("roundtrips every materialized field through a Compose env_file without service overrides", () => {
    const directory = scratch();
    const literal = `  fictional 'apostrophes' "quotes" $HOME \${SYNTHETIC_MISSING} $$ \\n \\r \\t \\' \\\\ end\\  `;
    const values: Record<string, string> = {
      PUBLISH_PORT: "18443",
      TRUST_PROXY: "1",
      DATABASE_URL: literal,
      SESSION_SECRET: literal,
      INSTALLATION_TOKEN: literal,
      LDAP_URL: literal,
      LDAP_BASE_DN: literal,
      LDAP_SEARCH_FILTER: "(uid={{username}})",
      LDAP_GROUP_BASE_DN: literal,
      LDAP_BIND_DN: literal,
      LDAP_BIND_CREDENTIALS: literal,
      LDAP_AUTHORIZED_GROUP: literal,
      EMAIL_MODE: "live",
      EMAIL_APP_URL: "https://fictional.example",
      EMAIL_TENANT_ID: "11111111-1111-1111-1111-111111111111",
      EMAIL_CLIENT_ID: "22222222-2222-2222-2222-222222222222",
      EMAIL_CREDENTIAL_SOURCE: "certificate",
      EMAIL_CLIENT_SECRET: literal,
      EMAIL_CERTIFICATE_SHA256: "ab".repeat(32),
      EMAIL_CERTIFICATE_PRIVATE_KEY: `-----BEGIN PRIVATE KEY-----\n${literal}\r\nfictional\\n-not-a-real-key\n-----END PRIVATE KEY-----\n`,
      EMAIL_SMTP_HOST: "smtp.fictional.example",
      EMAIL_SMTP_PORT: "465",
      EMAIL_SENDER_ADDRESS: "sender@fictional.example",
      EMAIL_SENDER_NAME: "Fictional 'name' \\ $HOME",
      EMAIL_CONNECTION_TIMEOUT_MS: "11000",
      EMAIL_GREETING_TIMEOUT_MS: "12000",
      EMAIL_SOCKET_TIMEOUT_MS: "33000",
    };
    expect(run(directory, values).status).toBe(0);
    // Isolate serializer round trips from the shipped service's configuration.
    const model = compose(
      directory,
      "services:\n  nlistly:\n    image: fictional/test\n    env_file: .env\n"
    );
    assertExact(
      model.services.nlistly.environment,
      Object.fromEntries(
        Object.entries({ ...values, NODE_ENV: "production", PORT: "3000" }).map(([key, value]) => [
          key,
          value.replace(/\$/g, () => "$$"),
        ])
      )
    );
    const actual = composeEnvironment(model);
    assertExact(actual, { ...values, NODE_ENV: "production", PORT: "3000" });
    const shipped = compose(directory);
    assertExact(composeEnvironment(shipped), { INSTALLATION_TOKEN: literal });
    const config = readEmailConfig(actual);
    expect(config.mode).toBe("live");
    expect(config.certificate?.privateKey === values.EMAIL_CERTIFICATE_PRIVATE_KEY).toBe(true);
    expect(config.port).toBe(465);
    expect([config.connectionTimeout, config.greetingTimeout, config.socketTimeout]).toEqual([
      11000, 12000, 33000,
    ]);
  });
});
