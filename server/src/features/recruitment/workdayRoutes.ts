import { Router, json, text, type Request, type RequestHandler } from "express";
import type { WorkdayImportOptions } from "@nlistly/shared";
import type { DataTransferStore } from "../../db/transfer/dataTransfer.js";
import { inspectWorkdayCsv, validateWorkdayOptions, workdayTemplateCsv } from "./workdayImport.js";

type ImportInput = { csv: string; options?: WorkdayImportOptions };

function input(value: unknown): ImportInput | undefined {
  if (typeof value === "string") return { csv: value };
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const body = value as Record<string, unknown>;
  if (
    Object.keys(body).some((key) => !["csv", "options"].includes(key)) ||
    typeof body.csv !== "string"
  )
    return;
  const options = validateWorkdayOptions(body.options ?? {});
  return options ? { csv: body.csv, options } : undefined;
}

/** Body limits are intentionally decoded only after both authentication and recruitment authority. */
export function workdayRoutes(
  store: DataTransferStore,
  authenticated: RequestHandler,
  permitted: RequestHandler,
  username: (request: Request) => string,
  preview: (request: Request, input: ImportInput) => ReturnType<DataTransferStore["previewWorkday"]>
): Router {
  const router = Router();
  router.use(authenticated, permitted, (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    res.set("X-Content-Type-Options", "nosniff");
    next();
  });
  router.use(
    json({ limit: "12mb" }),
    text({ type: ["text/csv", "application/csv", "application/vnd.ms-excel"], limit: "5mb" })
  );
  router.get("/template", (_req, res) => {
    res.set("Content-Disposition", 'attachment; filename="workday-import-template.csv"');
    res.type("text/csv; charset=utf-8").send(workdayTemplateCsv());
  });
  router.post("/inspect", (req, res) => {
    if (typeof req.body !== "string") {
      res.status(400).json({ error: "Send the Workday file as a CSV document." });
      return;
    }
    try {
      res.json(inspectWorkdayCsv(req.body));
    } catch (cause) {
      res
        .status(400)
        .json({ error: cause instanceof Error ? cause.message : "Unable to inspect the CSV." });
    }
  });
  router.post("/preview", async (req, res, next) => {
    const parsed = input(req.body);
    if (!parsed) {
      res.status(400).json({
        error: "Send a CSV document or a CSV with valid mapping, defaults and row selection.",
      });
      return;
    }
    if (Buffer.byteLength(parsed.csv) > 5 * 1024 * 1024) {
      res.status(413).json({ error: "The CSV is larger than 5 MB." });
      return;
    }
    try {
      res.json(await preview(req, parsed));
    } catch (error) {
      next(error);
    }
  });
  router.post("/import", async (req, res, next) => {
    const parsed = input(req.body);
    if (!parsed) {
      res.status(400).json({
        error: "Send a CSV document or a CSV with valid mapping, defaults and row selection.",
      });
      return;
    }
    if (Buffer.byteLength(parsed.csv) > 5 * 1024 * 1024) {
      res.status(413).json({ error: "The CSV is larger than 5 MB." });
      return;
    }
    try {
      const result = parsed.options
        ? await store.importWorkday(parsed.csv, username(req), parsed.options)
        : await store.importWorkday(parsed.csv, username(req));
      if (result.status === "invalid") {
        res.status(400).json({
          error:
            "Correct the selected rows or explicitly exclude them before importing. Nothing was imported.",
          ...result.preview,
        });
        return;
      }
      res.status(201).json(result.summary);
    } catch (error) {
      next(error);
    }
  });
  return router;
}
