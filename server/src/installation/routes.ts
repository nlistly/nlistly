import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import express, { Router, type Request, type RequestHandler } from "express";
import { InstallationError, type InstallationStore } from "./store.js";
import {
  createAuthenticationGuards,
  type AuthenticationLimits,
} from "../auth/authenticationGuards.js";
import { isAuthorizedUser, type LdapProfile } from "../auth/authorization.js";
import type { InstallationIdentity } from "@nlistly/shared";

declare module "express-session" {
  interface SessionData {
    installation?: { expiresAt: number; csrfToken: string; verifiedUsername?: string };
  }
}

const digest = (value: string) => createHash("sha256").update(value).digest();
const sameSecret = (left: string, right: string) => timingSafeEqual(digest(left), digest(right));
const save = (request: Request) =>
  new Promise<void>((resolve, reject) =>
    request.session.save((error) => (error ? reject(error) : resolve()))
  );
const regenerate = (request: Request) =>
  new Promise<void>((resolve, reject) =>
    request.session.regenerate((error) => (error ? reject(error) : resolve()))
  );
type Options = {
  authenticate?: RequestHandler;
  onReady?: () => void | Promise<void>;
  limits?: AuthenticationLimits;
};
const text = (value: unknown, max: number): value is string =>
  typeof value === "string" &&
  value.trim().length > 0 &&
  value.length <= max &&
  !/[\u0000-\u001f\u007f]/u.test(value);
const onlyKeys = (value: Record<string, unknown>, keys: string[]) =>
  Object.keys(value).every((key) => keys.includes(key));
function timeZone(value: unknown): value is string {
  if (!text(value, 64)) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}
function directoryIdentity(profile: LdapProfile | undefined): InstallationIdentity | undefined {
  if (
    !profile ||
    (!profile.authorizedByGroupSearch &&
      !isAuthorizedUser(profile, process.env.LDAP_AUTHORIZED_GROUP ?? "nlistly-users"))
  )
    return;
  const username = profile.uid ?? profile.sAMAccountName ?? profile.cn;
  if (!text(username, 100) || username !== username.trim()) return;
  return {
    username,
    firstName: text(profile.givenName, 100) ? profile.givenName.trim() : null,
    lastName: text(profile.sn, 100) ? profile.sn.trim() : null,
    email: text(profile.mail, 254) ? profile.mail.trim() : null,
  };
}

export function installationRoutes(store: InstallationStore, options: Options = {}): Router {
  const router = Router();
  const guards = createAuthenticationGuards(options.limits);
  const authenticate = guards.wrap(
    options.authenticate ??
      ((_request, _response, next) => next(new Error("Directory authentication is unavailable")))
  );
  const sameOrigin: RequestHandler = (request, response, next) => {
    const expected = `${request.protocol}://${request.get("host")}`;
    if (request.get("origin") !== expected || request.get("sec-fetch-site") === "cross-site") {
      response.status(403).json({
        error: "Installation requests must originate from this application.",
        code: "installation_origin",
      });
      return;
    }
    next();
  };
  router.get("/installation", async (_request, response) => {
    response.set("Cache-Control", "no-store");
    const state = (await store.status()).state;
    const token = process.env.INSTALLATION_TOKEN;
    const tokenInvalid = !token?.trim() || token.length < 32 || token.length > 512;
    response.json({
      state,
      ...(state !== "ready" && tokenInvalid
        ? {
            configuration: {
              issues: [
                { key: "INSTALLATION_TOKEN", reason: !token?.trim() ? "missing" : "invalid" },
              ],
              canUnlock: false,
            },
          }
        : {}),
    });
  });
  router.use("/installation", async (request, response, next) => {
    response.set("Cache-Control", "no-store");
    if (request.get("Authorization")) {
      response.status(403).json({ error: "Bearer credentials cannot install the application." });
      return;
    }
    if ((await store.status()).state === "ready") {
      response.status(404).end();
      return;
    }
    next();
  });
  router.post(
    "/installation/unlock",
    guards.ip,
    sameOrigin,
    express.json({ limit: "4kb" }),
    async (request, response) => {
      const expected = process.env.INSTALLATION_TOKEN;
      if (!expected?.trim() || expected.length < 32 || expected.length > 512) {
        response.status(503).json({
          error:
            "Configure INSTALLATION_TOKEN with at least 32 random characters in Docker before starting setup.",
          code: "installation_token_missing",
        });
        return;
      }
      const token: unknown = request.body?.token;
      if (typeof token !== "string" || token.length > 512) {
        response.status(400).json({ error: "A valid installation token is required." });
        return;
      }
      if (!sameSecret(token, expected)) {
        response.status(403).json({ error: "Incorrect installation token." });
        return;
      }
      await regenerate(request);
      const csrfToken = randomBytes(32).toString("hex");
      request.session.installation = { csrfToken, expiresAt: Date.now() + 15 * 60 * 1000 };
      await save(request);
      response.json({ csrfToken, stage: (await store.status()).stage ?? "database" });
    }
  );
  router.use("/installation", (request, response, next) => {
    const installation = request.session.installation;
    if (!installation || installation.expiresAt <= Date.now()) {
      delete request.session.installation;
      response.status(401).json({
        error: "Unlock installation again to continue.",
        code: "installation_session_expired",
      });
      return;
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      sameOrigin(request, response, () => {
        const csrfToken = request.get("X-Installation-CSRF");
        if (!csrfToken || !sameSecret(csrfToken, installation.csrfToken)) {
          response
            .status(403)
            .json({ error: "Invalid installation request.", code: "installation_csrf" });
          return;
        }
        next();
      });
    } else next();
  });
  router.get("/installation/session", async (request, response) => {
    response.json({
      csrfToken: request.session.installation!.csrfToken,
      stage: (await store.status()).stage ?? "database",
    });
  });
  router.post(
    "/installation/database",
    guards.ip,
    express.json({ limit: "4kb" }),
    async (_request, response) => {
      response.json(await store.diagnose());
    }
  );
  router.post(
    "/installation/initialize",
    guards.ip,
    express.json({ limit: "4kb" }),
    async (request, response) => {
      const input = request.body as Record<string, unknown> | undefined;
      if (
        !input ||
        !onlyKeys(input, ["organisationName", "timeZone", "confirmSchema"]) ||
        !text(input.organisationName, 150) ||
        !timeZone(input.timeZone) ||
        !text(input.confirmSchema, 64)
      ) {
        response.status(400).json({
          error:
            "Enter an organisation name, valid IANA timezone and the confirmed database schema.",
        });
        return;
      }
      const state = await store.status();
      if (state.state !== "setup" || state.stage === "administrator") {
        response
          .status(409)
          .json({ error: "This database cannot be initialised from its current state." });
        return;
      }
      await store.initialize({
        organisationName: input.organisationName.trim(),
        timeZone: input.timeZone,
        confirmSchema: input.confirmSchema,
      });
      response.json({ stage: "administrator" });
    }
  );
  const credentials: RequestHandler = async (request, response, next) => {
    const input = request.body as Record<string, unknown> | undefined;
    if (
      !input ||
      !text(input.username, 256) ||
      typeof input.password !== "string" ||
      input.password.length < 1 ||
      input.password.length > 1024
    ) {
      response.status(400).json({ error: "A valid username and password are required." });
      return;
    }
    const state = await store.status();
    if (state.state !== "setup" || state.stage !== "administrator") {
      response
        .status(409)
        .json({ error: "Initialise the database before verifying the first administrator." });
      return;
    }
    next();
  };
  const directory: RequestHandler = (request, response, next) => {
    authenticate(request, response, (error) => {
      if (error) {
        const failure = error as { code?: unknown; name?: unknown };
        response
          .status(failure.code === 49 || failure.name === "InvalidCredentialsError" ? 401 : 503)
          .json({
            error:
              failure.code === 49 || failure.name === "InvalidCredentialsError"
                ? "Incorrect username and/or password."
                : "Directory service unavailable. Check the configured LDAP connection and service account.",
          });
        return;
      }
      if (!request.session.installation || request.session.installation.expiresAt <= Date.now()) {
        response.status(401).json({ error: "Unlock installation again to continue." });
        return;
      }
      if (!directoryIdentity(request.user as LdapProfile | undefined)) {
        response
          .status(403)
          .json({ error: "This directory account is not eligible to use the application." });
        return;
      }
      next();
    });
  };
  router.post(
    "/installation/ldap",
    guards.ip,
    express.json({ limit: "4kb" }),
    credentials,
    (request, _response, next) => {
      delete request.session.installation!.verifiedUsername;
      next();
    },
    guards.account,
    directory,
    async (request, response) => {
      const identity = directoryIdentity(request.user as LdapProfile)!;
      request.session.installation!.verifiedUsername = identity.username;
      await save(request);
      response.json(identity);
    }
  );
  router.post(
    "/installation/complete",
    guards.ip,
    express.json({ limit: "4kb" }),
    credentials,
    (request, response, next) => {
      if (!request.session.installation!.verifiedUsername) {
        response
          .status(409)
          .json({ error: "Test and review the directory account before completing installation." });
        return;
      }
      if (
        !text(request.body.firstName, 100) ||
        !text(request.body.lastName, 100) ||
        !onlyKeys(request.body, ["username", "password", "firstName", "lastName"])
      ) {
        response.status(400).json({ error: "Valid first and last names are required." });
        return;
      }
      next();
    },
    guards.account,
    directory,
    async (request, response) => {
      const profile = request.user as LdapProfile;
      const identity = directoryIdentity(profile)!;
      if (identity.username !== request.session.installation!.verifiedUsername) {
        response
          .status(409)
          .json({ error: "The authenticated account changed. Test and review it again." });
        return;
      }
      await store.complete({
        username: identity.username,
        firstName: request.body.firstName.trim(),
        lastName: request.body.lastName.trim(),
        email: identity.email,
      });
      // The durable completion has committed. A cookie failure cannot reopen setup;
      // normal sign-in remains available to the newly created administrator.
      let signInRequired = false;
      try {
        await regenerate(request);
        await new Promise<void>((resolve, reject) =>
          request.logIn(profile, (error) => (error ? reject(error) : resolve()))
        );
      } catch {
        signInRequired = true;
        request.user = undefined;
        if (request.session)
          await new Promise<void>((resolve) => request.session.destroy(() => resolve()));
        response.clearCookie("connect.sid", { path: "/" });
      }
      try {
        await options.onReady?.();
      } catch {
        console.warn("Background startup deferred after installation.");
      }
      response.json({ complete: true, ...(signInRequired ? { signInRequired: true } : {}) });
    }
  );
  router.use(
    "/installation",
    (
      error: unknown,
      _request: Request,
      response: express.Response,
      _next: express.NextFunction
    ) => {
      if (error instanceof InstallationError) {
        response.status(error.status).json({ error: error.message, code: error.code });
        return;
      }
      const parser = error as { type?: string };
      if (parser.type === "entity.too.large" || parser.type === "entity.parse.failed") {
        response
          .status(parser.type === "entity.too.large" ? 413 : 400)
          .json({ error: "Invalid installation input." });
        return;
      }
      response.status(503).json({
        error:
          "Unable to complete this installation step. Check the configured services and retry.",
        code: "installation_failed",
      });
    }
  );
  router.use(async (request, response, next) => {
    const status = await store.status();
    if (status.state === "ready") return next();
    if (request.path === "/health") {
      response.status(503).json({
        status: "degraded",
        api: "connected",
        service: "nlistly-api",
        database: status.state === "unavailable" ? "unavailable" : "connected",
        installation: status.state,
      });
      return;
    }
    response.status(503).json({
      error: "Application installation is not complete or the database is unavailable.",
      code: "installation_not_ready",
    });
  });
  return router;
}
