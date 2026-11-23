import express, { type RequestHandler } from "express";
import type { HistoricalCapabilityStore } from "../../db/transfer/historicalCapability.js";
import { CapabilityError } from "../capability/capabilityError.js";
import { inputObject, pathId, plainText } from "../capability/capabilityInput.js";
import { historicalMapping } from "./historicalImport.js";

export function historicalCapabilityRoutes(
  store: HistoricalCapabilityStore,
  authenticate: RequestHandler,
  capability: RequestHandler,
  username: (req: express.Request) => string
) {
  const router = express.Router();
  let active = 0;
  router.use(authenticate, capability, (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  // Import discovery is safe for ordinary capability readers; record access
  // remains participant-scoped. All import-only entry points check current
  // scoped authority before allocating/parsing the large workbook body.
  router.use(
    ["/employee-match", "/inspect", "/preview", "/import", "/profiles"],
    async (req, _res, next) => {
      try {
        if (!(await store.context(username(req))).canImport)
          throw new CapabilityError(403, "historical_import_denied", "Import authority required.");
        next();
      } catch (error) {
        next(error);
      }
    }
  );
  router.use(express.json({ limit: "24mb" }));
  const run =
    (action: (req: express.Request, res: express.Response) => Promise<unknown>): RequestHandler =>
    async (req, res, next) => {
      if (active >= 2) {
        next(
          new CapabilityError(429, "import_busy", "Other imports are being checked. Retry shortly.")
        );
        return;
      }
      active++;
      try {
        await action(req, res);
      } catch (error) {
        next(error);
      } finally {
        active--;
      }
    };
  router.get(
    "/context",
    run(async (req, res) => {
      inputObject(req.query, []);
      res.json(await store.context(username(req)));
    })
  );
  router.get(
    "/employee-match",
    run(async (req, res) => {
      inputObject(req.query, ["namecode"]);
      res.json(await store.matchEmployee(plainText(req.query.namecode, 50, true), username(req)));
    })
  );
  router.post(
    "/inspect",
    run(async (req, res) => {
      const body = inputObject(req.body, ["filename", "content", "columns"]);
      const columns =
        body.columns === undefined
          ? undefined
          : historicalMapping({
              columns: body.columns,
              criteria: {},
              levels: {},
              excludedCodes: [],
            }).columns;
      res.json(
        await store.inspect(
          plainText(body.filename, 205, true),
          body.content,
          username(req),
          columns
        )
      );
    })
  );
  router.post(
    "/preview",
    run(async (req, res) => {
      res.json(await store.preview(req.body, username(req)));
    })
  );
  router.post(
    "/import",
    run(async (req, res) => {
      const body = inputObject(req.body, ["files", "backfill", "token"]);
      res.json(await store.importBatch(body, body.token, username(req)));
    })
  );
  router.put(
    "/profiles",
    run(async (req, res) => {
      res.json(await store.saveProfile(req.body, username(req)));
    })
  );
  router.get(
    "/records",
    run(async (req, res) => {
      inputObject(req.query, []);
      res.json(await store.list(username(req)));
    })
  );
  router.get(
    "/records/:id",
    run(async (req, res) => {
      inputObject(req.query, []);
      res.json(await store.get(pathId(req.params.id), username(req)));
    })
  );
  return router;
}
