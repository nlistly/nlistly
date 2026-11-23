import express from "express";
import type { CapabilityExceptionStore } from "../../db/capability/capabilityExceptions.js";
import { pathId } from "./capabilityInput.js";
export function capabilityExceptionRoutes(
  store: CapabilityExceptionStore,
  username: (req: express.Request) => string
) {
  const router = express.Router();
  router.post("/assignment-exceptions/:id/decision", async (req, res, next) => {
    try {
      res.json(await store.decideException(pathId(req.params.id), req.body, username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.post("/assignment-exceptions/:id/withdraw", async (req, res, next) => {
    try {
      res.json(await store.withdrawException(pathId(req.params.id), req.body, username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.get("/assignment-exceptions", async (req, res, next) => {
    try {
      res.json(await store.listExceptions(username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.post("/assignment-exceptions", async (req, res, next) => {
    try {
      res.status(201).json(await store.createException(req.body, username(req)));
    } catch (error) {
      next(error);
    }
  });
  return router;
}
