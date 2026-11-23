import express from "express";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { configurationIssues } from "../config/configuration.js";

/** No imports of app, SQL, LDAP, sessions, migrations or background workers. */
export function createBootstrapDiagnosticsApp(
  environment: Readonly<Record<string, string | undefined>>
) {
  const app = express();
  const configuration = { issues: configurationIssues(environment), canUnlock: false as const };
  app.disable("x-powered-by");
  app.use((_request, response, next) => {
    response.set("Cache-Control", "no-store");
    next();
  });
  app.get("/api/live", (_request, response) => response.json({ status: "alive" }));
  app.get("/api/health", (_request, response) =>
    response.status(503).json({
      status: "degraded",
      api: "connected",
      service: "nlistly-api",
      database: "unavailable",
    })
  );
  app.get("/api/installation", (_request, response) =>
    response.json({ state: "unavailable", configuration })
  );
  // Refuse before decoding any body. An HTTP caller cannot supply configuration,
  // select a connection target, unlock setup, authenticate or receive a cookie.
  app.use("/api", (_request, response) =>
    response.status(503).json({
      code: "configuration_required",
      error:
        "Configure the listed server environment variables and restart the server before continuing setup or signing in.",
      configuration,
    })
  );
  const clientDir =
    environment.SERVE_CLIENT === "false"
      ? undefined
      : resolve(
          environment.CLIENT_DIST_DIR ??
            fileURLToPath(new URL("../../../client/dist", import.meta.url))
        );
  if (clientDir && existsSync(clientDir)) {
    // Only the operator-selected trusted build output is served; its absolute
    // parent path may contain a dot-directory.
    app.use(express.static(clientDir, { dotfiles: "allow" }));
    app.get(/^(?!\/api(?:\/|$)).*/i, (_request, response) =>
      response.sendFile(resolve(clientDir, "index.html"), { dotfiles: "allow" })
    );
  }
  return app;
}
