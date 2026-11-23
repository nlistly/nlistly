import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, type AppOptions } from "../../http/app.js";
import { testIdentityProvider } from "../../__tests__/fixtures/samlIdentityProvider.js";

vi.mock("dotenv", () => ({ default: { config: () => ({}) } }));
vi.mock("../../db/index.js", () => ({ db: undefined, checkDatabase: async () => false }));
const idp = testIdentityProvider();
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
function fixture(options: AppOptions = {}, environment: Record<string, string> = {}) {
  for (const [key, value] of Object.entries({ ...idp.env, ...environment })) vi.stubEnv(key, value);
  const app = createApp({
    employeeStore: {
      findByNamecode: async () => ({
        id: 7,
        firstName: "Jane",
        lastName: "Doe",
        securityRole: "user",
      }),
    } as unknown as AppOptions["employeeStore"],
    ...options,
  });
  let cookie = "";
  const call = (method: "get" | "post", path: string) =>
    request(app)
      [method](path)
      .set("Host", "nlistly.test")
      .set("X-Forwarded-Proto", "https")
      .set("Origin", "https://nlistly.test")
      .set("Cookie", cookie);
  const remember = (response: { headers: Record<string, unknown> }) => {
    const cookies = response.headers["set-cookie"] as string[] | undefined;
    if (cookies) cookie = cookies.map((value) => value.split(";")[0]).join("; ");
  };
  const start = async () => {
    const result = await call("post", "/api/auth/saml/login").send({});
    remember(result);
    expect(result.status).toBe(200);
    return result.body.url as string;
  };
  return { app, call, start, remember };
}

describe("mounted SAML authentication", () => {
  it("reads an exact assertion attribute even when its name collides with a library profile field", async () => {
    const { call, start, remember } = fixture({}, { SAML_USERNAME_ATTRIBUTE: "issuer" });
    const url = await start();
    const result = await call("post", "/api/auth/saml/acs")
      .type("form")
      .send(idp.response(url, { accountAttribute: "issuer" }));
    remember(result);
    expect((await call("get", "/api/auth/me")).body.username).toBe("jdoe");
  });
  it("optionally signs requests and publishes only the paired public certificate", async () => {
    const { call, start } = fixture({}, { SAML_SP_PRIVATE_KEY: idp.key, SAML_SP_CERT: idp.cert });
    const url = new URL(await start());
    expect(url.searchParams.get("SigAlg")).toBe(
      "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256"
    );
    expect(url.searchParams.get("Signature")).toBeTruthy();
    const metadata = await call("get", "/api/auth/saml/metadata");
    expect(metadata.text).toContain('AuthnRequestsSigned="true"');
    expect(metadata.text).not.toContain("PRIVATE KEY");
  });
  it("accepts only one concurrent copy of a signed response", async () => {
    const { call, start } = fixture();
    const url = await start();
    const body = idp.response(url);
    const results = await Promise.all([
      call("post", "/api/auth/saml/acs").type("form").send(body),
      call("post", "/api/auth/saml/acs").type("form").send(body),
    ]);
    expect(results.map((result) => result.headers.location).sort()).toEqual([
      "/",
      "/login?error=saml",
    ]);
  });
  it("rejects tampering and a valid signature made by an untrusted identity provider", async () => {
    const untrusted = testIdentityProvider();
    for (const tamper of [false, true]) {
      const { call, start } = fixture();
      const url = await start();
      const body = tamper ? idp.response(url) : untrusted.response(url);
      if (tamper)
        body.SAMLResponse = Buffer.from(
          Buffer.from(body.SAMLResponse, "base64").toString().replace(">jdoe<", ">admin<")
        ).toString("base64");
      expect(
        (await call("post", "/api/auth/saml/acs").type("form").send(body)).headers.location
      ).toBe("/login?error=saml");
      expect((await call("get", "/api/auth/me")).status).toBe(401);
    }
  });
  it("leaves unknown employees roleless rather than provisioning or granting assertion roles", async () => {
    const lookup = vi.fn(async () => undefined);
    const { call, start, remember } = fixture({
      employeeStore: { findByNamecode: lookup } as unknown as AppOptions["employeeStore"],
    });
    const url = await start();
    const result = await call("post", "/api/auth/saml/acs").type("form").send(idp.response(url));
    remember(result);
    const me = await call("get", "/api/auth/me");
    expect(me.body).toMatchObject({ username: "jdoe", employeeId: null, role: null });
    expect(lookup).toHaveBeenCalledWith("jdoe");
  });
  it("bootstraps only after token unlock, account review and a fresh assertion for that same account", async () => {
    vi.stubEnv("INSTALLATION_TOKEN", "synthetic-installation-token-at-least-32-characters");
    let ready = false;
    const complete = vi.fn(async () => {
      ready = true;
      return { id: 1 };
    });
    const installation = {
      status: async () => ({ state: ready ? "ready" : "setup", stage: "administrator" }),
      complete,
    } as unknown as AppOptions["installation"];
    const { call, remember } = fixture({ installation });
    expect((await call("post", "/api/installation/saml/start").send({})).status).toBe(401);
    const unlocked = await call("post", "/api/installation/unlock").send({
      token: "synthetic-installation-token-at-least-32-characters",
    });
    expect(unlocked.status).toBe(200);
    remember(unlocked);
    const csrf = unlocked.body.csrfToken as string;
    expect(
      (
        await call("post", "/api/installation/saml/start")
          .set("X-Installation-CSRF", csrf)
          .set("Authorization", "Bearer synthetic-unused")
          .send({})
      ).status
    ).toBe(403);
    const begin = async (body = {}) =>
      call("post", "/api/installation/saml/start").set("X-Installation-CSRF", csrf).send(body);
    expect((await call("post", "/api/installation/saml/start").send({})).status).toBe(403);
    const verification = await begin();
    expect(verification.status).toBe(200);
    const verified = await call("post", "/api/auth/saml/acs")
      .type("form")
      .send(idp.response(verification.body.url));
    remember(verified);
    expect(verified.headers.location).toBe("/setup?saml=verified");
    expect(complete).not.toHaveBeenCalled();
    expect((await call("get", "/api/installation/saml/identity")).body.identity).toMatchObject({
      username: "jdoe",
      firstName: "Jane",
      lastName: "Doe",
    });
    const changed = await begin({ complete: true, firstName: "Jane", lastName: "Doe" });
    expect(changed.status).toBe(200);
    const rejected = await call("post", "/api/auth/saml/acs")
      .type("form")
      .send(idp.response(changed.body.url, { account: "other" }));
    expect(rejected.headers.location).toBe("/setup?error=saml");
    expect(complete).not.toHaveBeenCalled();
    const confirmation = await begin({ complete: true, firstName: "Jane", lastName: "Doe" });
    const finished = await call("post", "/api/auth/saml/acs")
      .type("form")
      .send(idp.response(confirmation.body.url));
    expect(finished.headers.location).toBe("/");
    expect(complete).toHaveBeenCalledExactlyOnceWith({
      username: "jdoe",
      firstName: "Jane",
      lastName: "Doe",
      email: null,
    });
    expect((await begin()).status).toBe(404);
  });
  it("publishes metadata and signs in with a real signed assertion without granting assertion roles", async () => {
    const { call, start, remember } = fixture();
    expect((await call("get", "/api/auth/providers")).body).toEqual({ provider: "saml" });
    const metadata = await call("get", "/api/auth/saml/metadata");
    expect(metadata.status).toBe(200);
    expect(metadata.text).toContain("urn:nlistly:test");
    const url = await start();
    const result = await call("post", "/api/auth/saml/acs").type("form").send(idp.response(url));
    expect(result.status).toBe(302);
    expect(result.headers.location).toBe("/");
    remember(result);
    const me = await call("get", "/api/auth/me");
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({ username: "jdoe", employeeId: 7, role: "user" });
    expect((await call("post", "/api/auth/logout").send({})).status).toBe(204);
    expect((await call("get", "/api/auth/me")).status).toBe(401);
  });
  it.each([
    { unsigned: true },
    { audience: "urn:other" },
    { issuer: "urn:attacker" },
    { expired: true },
    { recipient: "https://other.invalid/acs" },
    { inResponseTo: "_unknown" },
    { duplicateAccount: true },
  ])("rejects invalid signed responses %j", async (invalid) => {
    const { call, start } = fixture();
    const url = await start();
    const result = await call("post", "/api/auth/saml/acs")
      .type("form")
      .send(idp.response(url, invalid));
    expect(result.status).toBe(302);
    expect(result.headers.location).toBe("/login?error=saml");
    expect((await call("get", "/api/auth/me")).status).toBe(401);
  });
  it("rejects another browser's response, replay and attacker-controlled relay redirects", async () => {
    const first = fixture();
    const url = await first.start();
    const body = idp.response(url);
    const other = await request(first.app).post("/api/auth/saml/acs").type("form").send(body);
    expect(other.headers.location).toBe("/login?error=saml");
    const wrongRelay = await first
      .call("post", "/api/auth/saml/acs")
      .type("form")
      .send({ ...body, RelayState: "https://attacker.invalid" });
    expect(wrongRelay.headers.location).toBe("/login?error=saml");
    const secondUrl = await first.start();
    const secondBody = idp.response(secondUrl);
    const result = await first.call("post", "/api/auth/saml/acs").type("form").send(secondBody);
    expect(result.headers.location).toBe("/");
    first.remember(result);
    const replay = await first.call("post", "/api/auth/saml/acs").type("form").send(secondBody);
    expect(replay.headers.location).toBe("/login?error=saml");
  });
  it("blocks LDAP fallback and cross-origin mutations in SAML mode", async () => {
    const { call } = fixture();
    expect(
      (await call("post", "/api/auth/login").send({ username: "jdoe", password: "ignored" })).status
    ).toBe(404);
    expect(
      (
        await call("post", "/api/auth/saml/login")
          .set("Origin", "https://attacker.invalid")
          .send({})
      ).status
    ).toBe(403);
    expect(
      (await call("post", "/api/auth/logout").set("Origin", "https://attacker.invalid").send({}))
        .status
    ).toBe(403);
    expect(
      (await call("post", "/API/auth/logout").set("Origin", "https://attacker.invalid").send({}))
        .status
    ).toBe(403);
  });
});
