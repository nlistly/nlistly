import { Router, json, text, type Request, type RequestHandler } from "express";
import { EMPLOYEE_IMPORT_FIELDS, type EmployeeImportRequest } from "@nlistly/shared";
import type { EmployeeImportStore } from "../../db/transfer/employeeImport.js";
import { employeeMappingError, inspectEmployeeCsv } from "./employeeImport.js";
import { stringifyCsv } from "./csv.js";

function input(value: unknown): EmployeeImportRequest | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const body = value as Record<string, unknown>;
  if (
    Object.keys(body).some((key) => !["csv", "mapping"].includes(key)) ||
    typeof body.csv !== "string" ||
    employeeMappingError(body.mapping)
  )
    return;
  return { csv: body.csv, mapping: body.mapping as EmployeeImportRequest["mapping"] };
}
export function employeeImportRoutes(
  store: EmployeeImportStore,
  authenticated: RequestHandler,
  permitted: RequestHandler,
  username: (request: Request) => string
): Router {
  const router = Router();
  router.use(authenticated, permitted);
  router.use(
    json({ limit: "12mb" }),
    text({ type: ["text/csv", "application/csv", "application/vnd.ms-excel"], limit: "5mb" })
  );
  router.get("/template", (_req, res) => {
    res.set("Content-Disposition", 'attachment; filename="employee-import-template.csv"');
    res.type("text/csv; charset=utf-8").send(
      stringifyCsv(
        [],
        EMPLOYEE_IMPORT_FIELDS.map((field) => field.label)
      )
    );
  });
  router.post("/inspect", (req, res) => {
    if (typeof req.body !== "string") {
      res.status(400).json({ error: "Send a CSV document." });
      return;
    }
    try {
      res.json(inspectEmployeeCsv(req.body));
    } catch (error) {
      res
        .status(400)
        .json({ error: error instanceof Error ? error.message : "Unable to inspect the CSV." });
    }
  });
  for (const action of ["preview", "import"] as const)
    router.post(`/${action}`, async (req, res, next) => {
      const parsed = input(req.body);
      if (!parsed) {
        res.status(400).json({ error: "Send a CSV document with a valid column mapping." });
        return;
      }
      if (Buffer.byteLength(parsed.csv, "utf8") > 5 * 1024 * 1024) {
        res.status(413).json({ error: "The CSV is larger than 5 MB." });
        return;
      }
      try {
        if (action === "preview") {
          res.json(await store.preview(parsed, username(req)));
          return;
        }
        const result = await store.import(parsed, username(req));
        if (result.status === "invalid") {
          res.status(400).json({
            ...result,
            error: "Correct the CSV and check it again. Nothing was imported.",
          });
          return;
        }
        res.status(201).json(result);
      } catch (error) {
        next(error);
      }
    });
  return router;
}
