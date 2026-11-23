import { randomBytes, timingSafeEqual } from "node:crypto";
import express, { Router, type Request, type RequestHandler } from "express";
import { SAML, ValidateInResponseTo } from "@node-saml/node-saml";
import { SamlCache, samlIdentity } from "./saml.js";
import { pem, samlConfigurationIssues } from "./samlConfiguration.js";
import type { InstallationStore } from "../installation/store.js";
import type { InstallationIdentity } from "@nlistly/shared";

declare module "express-session" {
  interface SessionData {
    samlPending?: {
      relay: string;
      requestId: string;
      expiresAt: number;
      purpose: "login" | "verify" | "complete";
      firstName?: string;
      lastName?: string;
    };
    samlInstallationIdentity?: InstallationIdentity;
  }
}
const save = (request: Request) =>
  new Promise<void>((resolve, reject) =>
    request.session.save((error) => (error ? reject(error) : resolve()))
  );
const equal = (left: string, right: string) => {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
};
const name = (value: unknown): value is string =>
  typeof value === "string" &&
  value.trim().length > 0 &&
  value.length <= 100 &&
  !/[\u0000-\u001f\u007f]/u.test(value);

const object = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
function validateBearerConfirmation(
  tree: unknown,
  recipient: string,
  requestId: string,
  usernameAttribute: string
) {
  const assertion = object(object(tree).Assertion);
  const subjects = list(assertion.Subject);
  if (subjects.length !== 1 || list(object(subjects[0]).NameID).length !== 1)
    throw new Error("Ambiguous SAML subject");
  let username = object(list(object(subjects[0]).NameID)[0])._;
  if (usernameAttribute !== "nameID") {
    const attributes = list(assertion.AttributeStatement).flatMap((statement) =>
      list(object(statement).Attribute)
    );
    const claims = attributes.filter(
      (attribute) => object(object(attribute).$).Name === usernameAttribute
    );
    if (claims.length !== 1 || list(object(claims[0]).AttributeValue).length !== 1)
      throw new Error("Ambiguous SAML account claim");
    const value = object(list(object(claims[0]).AttributeValue)[0]);
    if (Object.keys(value).some((key) => key !== "_" && key !== "$"))
      throw new Error("Invalid structured SAML account claim");
    username = value._;
  }
  const valid =
    subjects.length === 1 &&
    list(object(subjects[0]).SubjectConfirmation).some((value) => {
      const confirmation = object(value);
      if (object(confirmation.$).Method !== "urn:oasis:names:tc:SAML:2.0:cm:bearer") return false;
      const data = list(confirmation.SubjectConfirmationData);
      if (data.length !== 1) return false;
      const attributes = object(object(data[0]).$);
      const expiry =
        typeof attributes.NotOnOrAfter === "string" ? Date.parse(attributes.NotOnOrAfter) : NaN;
      const before =
        attributes.NotBefore === undefined
          ? -Infinity
          : typeof attributes.NotBefore === "string"
            ? Date.parse(attributes.NotBefore)
            : NaN;
      return (
        attributes.Recipient === recipient &&
        attributes.InResponseTo === requestId &&
        expiry > Date.now() - 5_000 &&
        before <= Date.now() + 5_000
      );
    });
  if (!valid) throw new Error("Invalid SAML bearer confirmation");
  return username;
}

export function samlSameOrigin(origin: string): RequestHandler {
  return (request, response, next) => {
    if (
      ["GET", "HEAD", "OPTIONS"].includes(request.method) ||
      !request.path.toLowerCase().startsWith("/api/")
    )
      return next();
    if (request.get("Origin") !== origin || request.get("Sec-Fetch-Site") === "cross-site") {
      response.status(403).json({ error: "Requests must originate from this application." });
      return;
    }
    next();
  };
}

export function samlRoutes(options: {
  limit: RequestHandler;
  installation?: InstallationStore;
  onReady?: () => void | Promise<void>;
}): Router {
  if (samlConfigurationIssues(process.env).length)
    throw new Error("SAML configuration is missing or invalid");
  const origin = process.env.SAML_APP_URL!;
  const config = {
    issuer: process.env.SAML_SP_ENTITY_ID!,
    idpIssuer: process.env.SAML_IDP_ENTITY_ID!,
    callbackUrl: `${origin}/api/auth/saml/acs`,
    entryPoint: process.env.SAML_ENTRY_POINT!,
    idpCert: pem(process.env.SAML_IDP_CERT!).match(
      /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g
    )!,
    audience: process.env.SAML_SP_ENTITY_ID!,
    validateInResponseTo: ValidateInResponseTo.always,
    requestIdExpirationPeriodMs: 300_000,
    maxAssertionAgeMs: 300_000,
    acceptedClockSkewMs: 5_000,
    wantAssertionsSigned: true,
    wantAuthnResponseSigned: false,
    rejectReplayedAssertions: true,
    disableRequestedAuthnContext: true,
    identifierFormat: null,
    signatureAlgorithm: "sha256" as const,
    digestAlgorithm: "sha256",
    cacheProvider: new SamlCache(),
    ...(process.env.SAML_SP_PRIVATE_KEY
      ? {
          privateKey: pem(process.env.SAML_SP_PRIVATE_KEY),
          publicCert: pem(process.env.SAML_SP_CERT!),
        }
      : {}),
  };
  const client = new SAML(config);

  const usernameAttribute = process.env.SAML_USERNAME_ATTRIBUTE!;
  const router = Router();
  router.use(["/api/auth/saml", "/api/installation/saml"], (_request, response, next) => {
    response.set("Cache-Control", "no-store");
    next();
  });
  router.get("/api/auth/saml/metadata", (_request, response) =>
    response
      .type("application/samlmetadata+xml")
      .send(client.generateServiceProviderMetadata(null, config.publicCert ?? null))
  );
  const begin = async (
    request: Request,
    purpose: "login" | "verify" | "complete",
    firstName?: string,
    lastName?: string
  ) => {
    const relay = randomBytes(32).toString("hex");
    const requestId = `_${randomBytes(32).toString("hex")}`;
    request.session.samlPending = {
      relay,
      requestId,
      purpose,
      expiresAt: Date.now() + 300_000,
      firstName,
      lastName,
    };
    const url = await new SAML({
      ...config,
      forceAuthn: purpose !== "login",
      generateUniqueId: () => requestId,
    }).getAuthorizeUrlAsync(relay, {});
    await save(request);
    return url;
  };
  router.post(
    "/api/auth/saml/login",
    options.limit,
    express.json({ limit: "4kb" }),
    async (request, response) => {
      if (options.installation && (await options.installation.status()).state !== "ready") {
        response.status(503).json({ error: "Complete installation first." });
        return;
      }
      response.json({ url: await begin(request, "login") });
    }
  );
  const installer: RequestHandler = async (request, response, next) => {
    if (request.get("Authorization")) {
      response.status(403).json({ error: "Bearer credentials cannot install the application." });
      return;
    }
    if (!options.installation || (await options.installation.status()).state === "ready") {
      response.status(404).end();
      return;
    }
    const state = await options.installation.status();
    const installation = request.session.installation;
    if (!installation || installation.expiresAt <= Date.now()) {
      response.status(401).json({ error: "Unlock installation again." });
      return;
    }
    if (state.state !== "setup" || state.stage !== "administrator") {
      response.status(409).json({ error: "Initialise the database first." });
      return;
    }
    if (
      request.method === "POST" &&
      !equal(request.get("X-Installation-CSRF") ?? "", installation.csrfToken)
    ) {
      response.status(403).json({ error: "Invalid installation request." });
      return;
    }
    next();
  };
  router.get("/api/installation/saml/identity", installer, (request, response) =>
    response.json({ identity: request.session.samlInstallationIdentity ?? null })
  );
  router.post(
    "/api/installation/saml/start",
    options.limit,
    express.json({ limit: "4kb" }),
    installer,
    async (request, response) => {
      const complete = request.body?.complete === true;
      if (
        complete &&
        (!request.session.samlInstallationIdentity ||
          !name(request.body.firstName) ||
          !name(request.body.lastName))
      ) {
        response
          .status(400)
          .json({ error: "Verify the account and confirm first and last names." });
        return;
      }
      if (!complete) delete request.session.samlInstallationIdentity;
      response.json({
        url: await begin(
          request,
          complete ? "complete" : "verify",
          complete ? request.body.firstName.trim() : undefined,
          complete ? request.body.lastName.trim() : undefined
        ),
      });
    }
  );
  router.post(
    "/api/auth/saml/acs",
    options.limit,
    express.urlencoded({ extended: false, limit: "256kb", parameterLimit: 4 }),
    async (request, response) => {
      const pending = request.session.samlPending;
      delete request.session.samlPending;
      const failure =
        pending?.purpose && pending.purpose !== "login" ? "/setup?error=saml" : "/login?error=saml";
      try {
        // Persist one-use browser state before any asynchronous XML/signature processing.
        await save(request);
        if (
          !pending ||
          pending.expiresAt <= Date.now() ||
          typeof request.body?.RelayState !== "string" ||
          !equal(request.body.RelayState, pending.relay) ||
          typeof request.body.SAMLResponse !== "string"
        )
          throw new Error();
        const result = await client.validatePostResponseAsync({
          SAMLResponse: request.body.SAMLResponse,
        });
        if (!result.profile || result.loggedOut) throw new Error();
        // node-saml 5.x warns, rather than rejects, on a wrong bearer Recipient.
        // Inspect only its verified assertion tree, never the unverified response envelope.
        const username = validateBearerConfirmation(
          result.profile.getAssertion?.(),
          config.callbackUrl,
          pending.requestId,
          usernameAttribute
        );
        const profile = samlIdentity(
          { ...result.profile, [usernameAttribute]: username },
          usernameAttribute
        );
        if (pending.purpose !== "login") {
          const installation = request.session.installation;
          const status = await options.installation?.status();
          if (
            !options.installation ||
            !installation ||
            installation.expiresAt <= Date.now() ||
            status?.state !== "setup" ||
            status.stage !== "administrator"
          )
            throw new Error();
          const identity: InstallationIdentity = {
            username: profile.uid!,
            firstName: typeof profile.givenName === "string" ? profile.givenName : null,
            lastName: typeof profile.sn === "string" ? profile.sn : null,
            email: typeof profile.mail === "string" ? profile.mail : null,
          };
          if (pending.purpose === "verify") {
            request.session.samlInstallationIdentity = identity;
            await save(request);
            response.redirect("/setup?saml=verified");
            return;
          }
          if (
            identity.username !== request.session.samlInstallationIdentity?.username ||
            !pending.firstName ||
            !pending.lastName
          )
            throw new Error();
          await options.installation.complete({
            ...identity,
            firstName: pending.firstName,
            lastName: pending.lastName,
          });
          // Completion is durable. Failure to write a session must not reopen the installer.
          try {
            await options.onReady?.();
          } catch {
            console.warn("Background startup deferred after installation.");
          }
        } else if (options.installation && (await options.installation.status()).state !== "ready")
          throw new Error();
        await new Promise<void>((resolve, reject) =>
          request.logIn(profile, (error) => (error ? reject(error) : resolve()))
        );
        await save(request);
        response.redirect("/");
      } catch {
        response.redirect(failure);
      }
    }
  );
  router.use(
    (
      error: unknown,
      _request: Request,
      response: express.Response,
      _next: express.NextFunction
    ) => {
      void error;
      response
        .status(400)
        .json({ error: "Unable to process SAML sign-in. Retry or contact your administrator." });
    }
  );
  return router;
}
