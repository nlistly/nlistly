import express from "express";
import { hasPermission, type SecurityRole } from "@nlistly/shared";
import type { CapabilityAppointmentStore } from "../../db/capability/capabilityAppointments.js";
import type { CapabilityCatalogueStore } from "../../db/capability/capabilityCatalogue.js";
import type { CapabilityFrameworkStore } from "../../db/capability/capabilityFrameworks.js";
import { CapabilityError } from "./capabilityError.js";
import { inputObject, invalidInput, pathId, positiveInteger } from "./capabilityInput.js";
import { capabilityFrameworkRoutes } from "./capabilityFrameworkRoutes.js";
import { capabilityReviewRoutes } from "./capabilityReviewRoutes.js";
import type { CapabilityReviewStore } from "../../db/capability/capabilityReviews.js";
import type { CapabilityDevelopmentStore } from "../../db/capability/capabilityDevelopment.js";
import { capabilityDevelopmentRoutes } from "./capabilityDevelopmentRoutes.js";
import { capabilityExceptionRoutes } from "./capabilityExceptionRoutes.js";
import type { CapabilityExceptionStore } from "../../db/capability/capabilityExceptions.js";
import type { CapabilityTeamStore } from "../../db/capability/capabilityTeams.js";
import { capabilityTeamRoutes } from "./capabilityTeamRoutes.js";
import type { CapabilityMobilityStore } from "../../db/capability/capabilityMobility.js";
import { capabilityMobilityRoutes } from "./capabilityMobilityRoutes.js";
import { capabilitySkillsRoutes } from "./capabilitySkillsRoutes.js";
import {
  createCapabilitySkillsStore,
  type CapabilitySkillsStore,
} from "../../db/capability/capabilitySkills.js";

type Options = {
  appointments: CapabilityAppointmentStore;
  frameworks: CapabilityFrameworkStore;
  catalogue: CapabilityCatalogueStore;
  reviews: CapabilityReviewStore;
  development: CapabilityDevelopmentStore;
  exceptions: CapabilityExceptionStore;
  teams: CapabilityTeamStore;
  mobility: CapabilityMobilityStore;
  skills?: CapabilitySkillsStore;
  username: (req: express.Request) => string;
  role: (req: express.Request) => Promise<SecurityRole | null>;
};
function employeeIds(value: unknown): number[] {
  if (!Array.isArray(value)) return invalidInput();
  const ids = value.map(positiveInteger);
  if (new Set(ids).size !== ids.length) return invalidInput();
  return ids;
}
export function capabilityRoutes(options: Options) {
  const router = express.Router();
  const { appointments, frameworks, catalogue, username } = options;
  router.use("/skills", (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  router.use(async (req, _res, next) => {
    try {
      if (!req.isAuthenticated())
        throw new CapabilityError(401, "authentication_required", "Authentication required");
      if (!hasPermission(await options.role(req), "view:capability"))
        throw new CapabilityError(403, "capability_access_denied", "Capability access denied");
      await appointments.resolveActor(username(req));
      next();
    } catch (error) {
      next(error);
    }
  });
  router.get("/context", async (req, res, next) => {
    try {
      res.set("Cache-Control", "no-store");
      res.json(await appointments.context(username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.get("/catalogue", async (req, res, next) => {
    try {
      res.json(await catalogue.catalogue(username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.get("/directory", async (req, res, next) => {
    try {
      res.json(await catalogue.directory(username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.get("/disciplines/:id/awards", async (req, res, next) => {
    try {
      res.json(await catalogue.leadAwards(pathId(req.params.id), username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.get("/appointments", async (req, res, next) => {
    try {
      res.json(await appointments.getConfiguration(username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.get("/appointments/candidates", async (req, res, next) => {
    try {
      inputObject(req.query, []);
      res.json(await appointments.listCandidates(username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.use(
    ["/appointments/disciplines/:id", "/appointments/mobility"],
    async (req, _res, next) => {
      try {
        const actor = await appointments.resolveActor(username(req));
        if (!hasPermission(actor.securityRole, "manage:settings"))
          throw new CapabilityError(
            403,
            "settings_access_denied",
            "Settings administration required"
          );
        next();
      } catch (error) {
        next(error);
      }
    }
  );
  router.put("/appointments/disciplines/:id", async (req, res, next) => {
    try {
      const id = pathId(req.params.id);
      const body = inputObject(req.body, ["employeeId"]);
      const employeeId = body.employeeId === null ? null : positiveInteger(body.employeeId);
      await appointments.replaceDisciplineLead(id, employeeId, username(req));
      if (employeeId === null) res.status(204).send();
      else res.json({ disciplineId: id, employeeId });
    } catch (error) {
      next(error);
    }
  });
  router.put("/appointments/mobility", async (req, res, next) => {
    try {
      const body = inputObject(req.body, ["employeeIds"]);
      const ids = employeeIds(body.employeeIds);
      await appointments.replaceMobilityCoordinators(ids, username(req));
      if (!ids.length) res.status(204).send();
      else res.json({ employeeIds: ids });
    } catch (error) {
      next(error);
    }
  });
  router.use(capabilityFrameworkRoutes(frameworks, username));
  router.use(capabilityReviewRoutes(options.reviews, username));
  router.use(capabilityDevelopmentRoutes(options.development, username));
  router.use(capabilityExceptionRoutes(options.exceptions, username));
  router.use(capabilityTeamRoutes(options.teams, username));
  router.use(capabilityMobilityRoutes(options.mobility, username));
  router.use(capabilitySkillsRoutes(options.skills ?? createCapabilitySkillsStore(), username));
  router.use((_req, _res, next) => next(new CapabilityError(404, "not_found", "Record not found")));
  return router;
}
