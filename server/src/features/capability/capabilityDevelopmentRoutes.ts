import express from "express";
import type { CapabilityDevelopmentStore } from "../../db/capability/capabilityDevelopment.js";
import { pathId } from "./capabilityInput.js";

export function capabilityDevelopmentRoutes(
  store: CapabilityDevelopmentStore,
  username: (req: express.Request) => string
) {
  const router = express.Router();
  router.get("/me", async (req, res, next) => {
    try {
      res.json(await store.me(username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.post("/targets", async (req, res, next) => {
    try {
      res.status(201).json(await store.createTarget(req.body, username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.patch("/targets/:id", async (req, res, next) => {
    try {
      res.json(await store.updateTarget(pathId(req.params.id), req.body, username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.post("/actions", async (req, res, next) => {
    try {
      res.status(201).json(await store.createAction(req.body, username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.patch("/actions/:id", async (req, res, next) => {
    try {
      res.json(await store.updateAction(pathId(req.params.id), req.body, username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.get("/reviews/:id/actions", async (req, res, next) => {
    try {
      res.json(await store.listReviewActions(pathId(req.params.id), username(req)));
    } catch (error) {
      next(error);
    }
  });
  return router;
}
