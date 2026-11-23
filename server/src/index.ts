import dotenv from "dotenv";
import { fileURLToPath } from "node:url";
import { bootConfigurationIssues } from "./config/configuration.js";

dotenv.config({ path: fileURLToPath(new URL("../../.env", import.meta.url)), quiet: true });

if (bootConfigurationIssues(process.env).length) {
  const { createBootstrapDiagnosticsApp } = await import("./http/bootstrapDiagnostics.js");
  const port = Number(process.env.PORT ?? 3000);
  const listener = createBootstrapDiagnosticsApp(process.env).listen(port, () => {
    console.warn(
      "nlistly API is live in diagnostics-only mode; configure the listed environment variables and restart."
    );
  });
  let stopping = false;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    listener.close((error) => {
      if (error) process.exitCode = 1;
    });
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
} else {
  // Runtime/programming failures must not be disguised as configuration problems.
  await import("./http/runtime.js");
}
