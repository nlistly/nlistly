import express, { type RequestHandler } from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { historicalCapabilityRoutes } from "../historicalCapabilityRoutes.js";
import type { HistoricalCapabilityStore } from "../../../db/transfer/historicalCapability.js";
import { CapabilityError } from "../../capability/capabilityError.js";
const pass: RequestHandler = (_req, _res, next) => next();
function fixture() {
  const context = vi.fn(async () => ({
    canImport: false,
    disciplines: [],
    frameworks: [],
    criteria: [],
    profiles: [],
  }));
  const list = vi.fn(async () => []);
  const preview = vi.fn(async () => ({ private: "must never be reached" }));
  const store = { context, list, preview } as unknown as HistoricalCapabilityStore;
  const app = express();
  app.use(historicalCapabilityRoutes(store, pass, pass, () => "participant"));
  app.use(
    (error: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res
        .status(error instanceof CapabilityError ? error.status : 400)
        .json({ error: error.message });
    }
  );
  return { app, context, list, preview };
}
describe("historical import-only HTTP admission", () => {
  it.each(["/inspect", "/preview", "/import", "/profiles", "/employee-match"])(
    "denies import-only %s to an ordinary reader before handler dispatch",
    async (path) => {
      const f = fixture();
      const response =
        path === "/employee-match"
          ? request(f.app).get(path)
          : path === "/profiles"
            ? request(f.app).put(path).send({})
            : request(f.app).post(path).send({});
      await response.expect(403);
      expect(f.preview).not.toHaveBeenCalled();
    }
  );
  it("denies a mere evidence reader before parsing malformed import JSON", async () => {
    const f = fixture();
    await request(f.app)
      .post("/preview")
      .set("Content-Type", "application/json")
      .send('{"private":')
      .expect(403);
    expect(f.preview).not.toHaveBeenCalled();
    expect(f.context).toHaveBeenCalledExactlyOnceWith("participant");
  });
  it("keeps ordinary participant records independent of import authority", async () => {
    const f = fixture();
    await request(f.app).get("/records").expect(200, []);
    expect(f.list).toHaveBeenCalledExactlyOnceWith("participant");
    expect(f.context).not.toHaveBeenCalled();
  });
});
