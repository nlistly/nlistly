import { Router, type Request, type RequestHandler } from "express";
// Own the Express session typing instead of relying on app.ts's passport import.
import type {} from "passport";
import type { Permission } from "@nlistly/shared";
import { CapabilityError } from "../capability/capabilityError.js";
import {
  departmentScopeReviewInput,
  organisationGrantsInput,
  organisationPathId,
  organisationId,
  organisationSettingsInput,
  organisationUnitInput,
  type OrganisationOptionsContext,
  type OrganisationStore,
} from "../../db/organisation/organisation.js";

import type { DepartmentScopeReviewBinding } from "../../http/departmentScopeReview.js";

function pathId(value: unknown): number {
  if (typeof value !== "string" || !/^[1-9]\d*$/.test(value))
    throw new CapabilityError(400, "invalid_organisation_input", "Invalid organisation ID");
  return organisationId(Number(value));
}
// Parse the raw query so Express cannot silently discard unknown/prototype keys
// or collapse duplicates before the exactly-one-or-none contract is checked.
function optionsContext(request: Request): OrganisationOptionsContext | undefined {
  const start = request.originalUrl.indexOf("?");
  const entries = [...new URLSearchParams(start < 0 ? "" : request.originalUrl.slice(start + 1))];
  if (!entries.length) return undefined;
  const [key, value] = entries[0]!;
  if (entries.length !== 1 || (key !== "employeeId" && key !== "rarId")) {
    throw new CapabilityError(
      400,
      "invalid_organisation_input",
      "Provide only employeeId or rarId"
    );
  }
  return key === "employeeId" ? { employeeId: pathId(value) } : { rarId: pathId(value) };
}
export function organisationRoutes(
  store: OrganisationStore,
  authenticate: RequestHandler,
  authorize: (permission: Permission) => RequestHandler,
  username: (request: Request) => string,
  scopeReviewBinding: DepartmentScopeReviewBinding
): Router {
  const router = Router();
  const guards = (permission: Permission) => [authenticate, authorize(permission)];
  router.get("/org", ...guards("view:org"), async (req, res, next) => {
    try {
      res.json(await store.directory(username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.get("/organisation", ...guards("manage:settings"), async (req, res, next) => {
    try {
      res.json(await store.adminData(username(req)));
    } catch (error) {
      next(error);
    }
  });
  const authorizeOptions: RequestHandler = (req, res, next) => {
    try {
      authorize(optionsContext(req)?.employeeId !== undefined ? "manage:people" : "manage:rar")(
        req,
        res,
        next
      );
    } catch (error) {
      next(error);
    }
  };
  router.get("/organisation/options", authenticate, authorizeOptions, async (req, res, next) => {
    try {
      const context = optionsContext(req);
      res.json(
        await (context ? store.options(username(req), context) : store.options(username(req)))
      );
    } catch (error) {
      next(error);
    }
  });
  router.post("/organisation/units", ...guards("manage:settings"), async (req, res, next) => {
    try {
      res.status(201).json(await store.createUnit(organisationUnitInput(req.body), username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.patch("/organisation/units/:id", ...guards("manage:settings"), async (req, res, next) => {
    try {
      res.json(
        await store.updateUnit(
          pathId(req.params.id),
          organisationUnitInput(req.body),
          username(req)
        )
      );
    } catch (error) {
      next(error);
    }
  });
  router.delete("/organisation/units/:id", ...guards("manage:settings"), async (req, res, next) => {
    try {
      await store.removeUnit(pathId(req.params.id), username(req));
      res.sendStatus(204);
    } catch (error) {
      next(error);
    }
  });
  router.put("/organisation/settings", ...guards("manage:settings"), async (req, res, next) => {
    try {
      res.json(await store.updateSettings(organisationSettingsInput(req.body), username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.get("/employees/:id/org-scopes", ...guards("manage:security"), async (req, res, next) => {
    try {
      res.set("Cache-Control", "no-store");
      const id = organisationPathId(req.params.id);
      const { authority, ...snapshot } = await store.scopeReview(id, username(req));
      res.json({ ...snapshot, review: scopeReviewBinding.issue(req, id, authority) });
    } catch (error) {
      next(error);
    }
  });
  router.put("/employees/:id/org-scopes", ...guards("manage:security"), async (req, res, next) => {
    try {
      const body: unknown = req.body;
      if (
        !body ||
        typeof body !== "object" ||
        Array.isArray(body) ||
        Object.keys(body).some((key) => key !== "grants" && key !== "expected" && key !== "review")
      ) {
        throw new CapabilityError(
          400,
          "invalid_organisation_input",
          "Provide explicit expected and grants arrays"
        );
      }
      const id = organisationPathId(req.params.id);
      const command = body as Record<string, unknown>;
      const grants = organisationGrantsInput(command.grants);
      const expected = organisationGrantsInput(command.expected);
      const review = departmentScopeReviewInput(command.review);
      await scopeReviewBinding.verify(req, id, review);
      res.json(await store.replaceGrants(id, grants, username(req), expected, review));
    } catch (error) {
      next(error);
    }
  });
  return router;
}
