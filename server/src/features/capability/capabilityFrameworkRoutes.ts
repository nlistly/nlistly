import express from "express";
import type { CapabilityFrameworkStore } from "../../db/capability/capabilityFrameworks.js";
import { pathId } from "./capabilityInput.js";

export function capabilityFrameworkRoutes(
  store: CapabilityFrameworkStore,
  username: (req: express.Request) => string
) {
  const router = express.Router();
  router.get("/scales/published", async (req, res, next) => {
    try {
      res.json(await store.listPublishedScales(username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.get("/scales", async (req, res, next) => {
    try {
      res.json(await store.listScales(username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.get("/competencies/:id/frameworks", async (req, res, next) => {
    try {
      res.json(await store.listFrameworks(pathId(req.params.id), username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.post("/competencies/:id/frameworks", async (req, res, next) => {
    try {
      res
        .status(201)
        .json(await store.createFramework(pathId(req.params.id), req.body, username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.get("/frameworks/:id", async (req, res, next) => {
    try {
      res.json(await store.getFramework(pathId(req.params.id), username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.put("/frameworks/:id", async (req, res, next) => {
    try {
      res.json(await store.updateFramework(pathId(req.params.id), req.body, username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.post("/frameworks/:id/publish", async (req, res, next) => {
    try {
      res.json(await store.publishFramework(pathId(req.params.id), req.body, username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.post("/frameworks/:id/retire", async (req, res, next) => {
    try {
      res.json(await store.retireFramework(pathId(req.params.id), req.body, username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.get("/disciplines/:id/criteria", async (req, res, next) => {
    try {
      res.json(await store.listCriteria(pathId(req.params.id), username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.post("/disciplines/:id/criteria", async (req, res, next) => {
    try {
      res
        .status(201)
        .json(await store.createCriterion(pathId(req.params.id), req.body, username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.put("/criteria/:id", async (req, res, next) => {
    try {
      res.json(await store.updateCriterion(pathId(req.params.id), req.body, username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.post("/criteria/:id/archive", async (req, res, next) => {
    try {
      res.json(await store.archiveCriterion(pathId(req.params.id), req.body, username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.post("/scales", async (req, res, next) => {
    try {
      res.status(201).json(await store.createScale(req.body, username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.put("/scales/:id", async (req, res, next) => {
    try {
      res.json(await store.updateScale(pathId(req.params.id), req.body, username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.post("/scales/:id/publish", async (req, res, next) => {
    try {
      res.json(await store.publishScale(pathId(req.params.id), req.body, username(req)));
    } catch (error) {
      next(error);
    }
  });
  return router;
}
