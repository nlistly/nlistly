import express from "express";
import { hasPermission, type SecurityRole } from "@nlistly/shared";
import { CapabilityError } from "../capability/capabilityError.js";
import { teamId, teamManagementInput, type TeamStore } from "../../db/organisation/teams.js";

export type TeamRouteOptions = {
  store: TeamStore;
  username: (req: express.Request) => string;
  role: (req: express.Request) => SecurityRole | null | Promise<SecurityRole | null>;
};
function pathTeamId(value: unknown): number {
  if (typeof value !== "string" || !/^[1-9][0-9]*$/.test(value))
    throw new CapabilityError(400, "invalid_team_input", "Invalid team identifier");
  return teamId(Number(value));
}
export function teamRoutes(options: TeamRouteOptions) {
  const router = express.Router();
  router.use(async (req, res, next) => {
    res.set("Cache-Control", "no-store");
    try {
      if (!req.isAuthenticated?.())
        throw new CapabilityError(401, "authentication_required", "Authentication required");
      const permission =
        req.method === "GET" || req.method === "HEAD" ? "view:teams" : "manage:teams";
      if (!hasPermission(await options.role(req), permission))
        throw new CapabilityError(403, "team_access_denied", "Team action access required");
      if (Object.keys(req.query).length)
        throw new CapabilityError(400, "invalid_team_input", "Unexpected team query parameters");
      next();
    } catch (error) {
      next(error);
    }
  });
  router.get("/", async (req, res, next) => {
    try {
      res.json(await options.store.list(options.username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.get("/:id/members", async (req, res, next) => {
    try {
      res.json(await options.store.members(pathTeamId(req.params.id), options.username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.post("/", async (req, res, next) => {
    try {
      res
        .status(201)
        .json(await options.store.create(teamManagementInput(req.body), options.username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.patch("/:id", async (req, res, next) => {
    try {
      const result = await options.store.update(
        pathTeamId(req.params.id),
        teamManagementInput(req.body),
        options.username(req)
      );
      if (!result) throw new CapabilityError(404, "not_found", "Team not found");
      res.json(result);
    } catch (error) {
      next(error);
    }
  });
  router.delete("/:id", async (req, res, next) => {
    try {
      if (!(await options.store.remove(pathTeamId(req.params.id), options.username(req))))
        throw new CapabilityError(404, "not_found", "Team not found");
      res.status(204).send();
    } catch (error) {
      next(error);
    }
  });
  return router;
}
