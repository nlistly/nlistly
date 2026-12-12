import { Router, type RequestHandler } from "express";
import type { ApplicantProfileEmployeeLinkInput, ApplicantProfileInput } from "@nlistly/shared";
import type { ApplicantProfileStore } from "../../db/recruitment/applicantProfiles.js";
import { requireRolelessEmployeeCreate, validateEmployeeInput } from "../people/employeeInput.js";
import type { LdapProfile } from "../../auth/authorization.js";

function actor(user: unknown): string {
  const profile = user as LdapProfile;
  return profile.uid ?? profile.sAMAccountName ?? profile.cn ?? "";
}

function positiveId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}
function routeId(value: unknown): number | undefined {
  if (typeof value !== "string" || !/^[1-9]\d*$/.test(value)) return undefined;
  const id = Number(value);
  return positiveId(id) ? id : undefined;
}
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function applicantProfileInput(value: unknown): ApplicantProfileInput | undefined {
  if (!record(value)) return undefined;
  const { firstName, lastName } = value;
  if (typeof firstName !== "string" || typeof lastName !== "string") return undefined;
  if (
    !firstName.trim() ||
    !lastName.trim() ||
    firstName.trim().length > 100 ||
    lastName.trim().length > 100
  )
    return undefined;
  return { firstName: firstName.trim(), lastName: lastName.trim() };
}
function employeeLinkInput(value: unknown): ApplicantProfileEmployeeLinkInput | undefined {
  if (!record(value)) return undefined;
  const hasId = Object.hasOwn(value, "employeeId");
  const hasEmployee = Object.hasOwn(value, "employee");
  if (hasId === hasEmployee) return undefined;
  if (value.requireActiveEmployee !== undefined && (!hasId || value.requireActiveEmployee !== true))
    return undefined;
  if (hasId) {
    if (!positiveId(value.employeeId)) return undefined;
    return value.requireActiveEmployee
      ? { employeeId: value.employeeId, requireActiveEmployee: true }
      : { employeeId: value.employeeId };
  }
  const employee = validateEmployeeInput(value.employee);
  if (employee) requireRolelessEmployeeCreate(employee);
  return employee ? { employee } : undefined;
}

/** Recruiter identity management; employee creation/linking additionally needs manager authority. */
export function applicantProfileRoutes(
  store: ApplicantProfileStore,
  authenticate: RequestHandler,
  authorizeApplicants: RequestHandler,
  authorizeEmployeeLink: RequestHandler
): Router {
  const router = Router();
  router.use(authenticate, authorizeApplicants);
  router.get("/", async (_request, response, next) => {
    try {
      response.json(await store.list());
    } catch (error) {
      next(error);
    }
  });
  router.get("/:id", async (request, response, next) => {
    try {
      const id = routeId(request.params.id);
      if (!id) {
        response.status(400).json({ error: "Invalid applicant ID." });
        return;
      }
      const candidate = await store.get(id);
      if (!candidate) {
        response.status(404).json({ error: "Applicant not found." });
        return;
      }
      response.json(candidate);
    } catch (error) {
      next(error);
    }
  });
  router.post("/", async (request, response, next) => {
    try {
      const input = applicantProfileInput(request.body);
      if (!input) {
        response.status(400).json({
          error: "An applicant's first and last names are required (maximum 100 characters each).",
        });
        return;
      }
      response.status(201).json(await store.create(input, actor(request.user)));
    } catch (error) {
      next(error);
    }
  });
  router.patch("/:id", async (request, response, next) => {
    try {
      const id = routeId(request.params.id);
      const input = applicantProfileInput(request.body);
      if (!id || !input) {
        response
          .status(400)
          .json({ error: "A valid applicant ID and first and last names are required." });
        return;
      }
      const candidate = await store.update(id, input, actor(request.user));
      if (!candidate) {
        response.status(404).json({ error: "Applicant not found." });
        return;
      }
      response.json(candidate);
    } catch (error) {
      next(error);
    }
  });
  router.delete("/:id", async (request, response, next) => {
    try {
      const id = routeId(request.params.id);
      if (!id) {
        response.status(400).json({ error: "Invalid applicant ID." });
        return;
      }
      const result = await store.remove(id, actor(request.user));
      if (result === "not_found") {
        response.status(404).json({ error: "Applicant not found." });
        return;
      }
      if (result === "has_applications") {
        response.status(409).json({
          error:
            "This applicant has applications. Remove those applications before deleting the applicant.",
        });
        return;
      }
      if (result === "linked_employee") {
        response
          .status(409)
          .json({ error: "An applicant linked to an employee cannot be deleted." });
        return;
      }
      response.sendStatus(204);
    } catch (error) {
      next(error);
    }
  });
  router.post("/:id/employee", authorizeEmployeeLink, async (request, response, next) => {
    try {
      const id = routeId(request.params.id);
      const input = employeeLinkInput(request.body);
      if (!id || !input) {
        response.status(400).json({
          error:
            "Provide a valid applicant ID and either an employee ID or complete employee details, not both.",
        });
        return;
      }
      const result = await store.createOrLinkEmployee(id, input, actor(request.user));
      if (result.status === "not_found") {
        response.status(404).json({ error: "Applicant not found." });
        return;
      }
      if (result.status === "employee_not_found") {
        response.status(404).json({
          error: input.requireActiveEmployee
            ? "This employee is no longer available. Select another active employee."
            : "Employee not found.",
        });
        return;
      }
      if (result.status === "conflict") {
        response.status(409).json({
          error:
            "The applicant or employee is already linked, or the employee namecode is already in use.",
        });
        return;
      }
      if (result.status === "invalid_employee") {
        response
          .status(400)
          .json({ error: "Select existing employee references and valid employee details." });
        return;
      }
      response.json(result.candidate);
    } catch (error) {
      next(error);
    }
  });
  return router;
}
