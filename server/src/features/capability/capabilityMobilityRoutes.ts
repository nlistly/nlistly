import express from "express";
import type { CapabilityMobilityStore } from "../../db/capability/capabilityMobility.js";
import { inputObject, invalidInput, pathId } from "./capabilityInput.js";
export function capabilityMobilityRoutes(
  store: CapabilityMobilityStore,
  username: (req: express.Request) => string
) {
  const router = express.Router();
  router.post("/mobility/interests", async (req, res, next) => {
    try {
      inputObject(req.query, []);
      res.status(201).json(await store.createInterest(req.body, username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.post("/mobility/interests/:id/withdraw", async (req, res, next) => {
    try {
      inputObject(req.query, []);
      res.json(await store.withdrawInterest(pathId(req.params.id), req.body, username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.post("/mobility/interests/:id/acknowledge", async (req, res, next) => {
    try {
      inputObject(req.query, []);
      res.json(await store.acknowledgeInterest(pathId(req.params.id), req.body, username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.post("/mobility/interests/:id/close", async (req, res, next) => {
    try {
      inputObject(req.query, []);
      res.json(await store.closeInterest(pathId(req.params.id), req.body, username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.get("/mobility/interests", async (req, res, next) => {
    try {
      const query = inputObject(req.query, ["scope"]);
      if (query.scope !== undefined && query.scope !== "own" && query.scope !== "inbox")
        return invalidInput();
      res.json(await store.listInterests(username(req), query.scope ?? "own"));
    } catch (error) {
      next(error);
    }
  });
  router.get("/mobility/roles", async (req, res, next) => {
    try {
      inputObject(req.query, []);
      res.json(await store.listRoles(username(req)));
    } catch (error) {
      next(error);
    }
  });
  return router;
}
