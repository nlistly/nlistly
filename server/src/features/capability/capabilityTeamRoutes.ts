import express from "express";
import type { CapabilityTeamStore } from "../../db/capability/capabilityTeams.js";
import { inputObject, pathId } from "./capabilityInput.js";
export function capabilityTeamRoutes(
  store: CapabilityTeamStore,
  username: (req: express.Request) => string
) {
  const router = express.Router();
  router.get("/teams", async (req, res, next) => {
    try {
      inputObject(req.query, []);
      res.json(await store.listTeams(username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.get("/teams/:id", async (req, res, next) => {
    try {
      inputObject(req.query, []);
      res.json(await store.getTeam(pathId(req.params.id), username(req)));
    } catch (error) {
      next(error);
    }
  });
  return router;
}
