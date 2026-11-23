import express, { type RequestHandler } from "express";
import type { CompetencyInput, DisciplineInput } from "@nlistly/shared";
import type {
  RoleClassificationStore,
  ClassificationWriteResult,
} from "../../db/settings/roleClassification.js";

function nameInput(value: unknown, maxLength = 100): DisciplineInput | undefined {
  if (!value || typeof value !== "object") return;
  const name = (value as Record<string, unknown>).name;
  if (typeof name !== "string" || !name.trim() || name.length > maxLength) return;
  return { name: name.trim() };
}
function competencyInput(value: unknown): CompetencyInput | undefined {
  const named = nameInput(value);
  if (!named) return;
  const disciplineId = (value as Record<string, unknown>).disciplineId;
  if (typeof disciplineId !== "number" || !Number.isSafeInteger(disciplineId) || disciplineId < 1)
    return;
  return { ...named, disciplineId };
}
function parseId(value: string): number | undefined {
  if (!/^[1-9]\d*$/.test(value)) return;
  const id = Number(value);
  return Number.isSafeInteger(id) ? id : undefined;
}
function writeResponse(
  response: express.Response,
  result: ClassificationWriteResult,
  created: boolean
) {
  if (result.status === "ok") {
    response.status(created ? 201 : 200).json(result.record);
    return;
  }
  if (result.status === "not_found") {
    response.status(404).json({ error: "Setting not found." });
    return;
  }
  if (result.status === "no_discipline") {
    response.status(400).json({ error: "Select an existing discipline." });
    return;
  }
  response
    .status(409)
    .json({ error: "That name is already in use in this discipline or settings list." });
}

/** Uses the same settings permission as the rest of Administration. */
export function roleClassificationRoutes(
  store: RoleClassificationStore,
  authenticate: RequestHandler,
  authorize: RequestHandler,
  username: (request: express.Request) => string
): express.Router {
  const router = express.Router();
  router.use(["/disciplines", "/competencies", "/pay-bands"], authenticate, authorize);
  router.post("/pay-bands", async (req, res, next) => {
    try {
      const input = nameInput(req.body, 50);
      if (!input) {
        res.status(400).json({ error: "A pay band name of 1–50 characters is required." });
        return;
      }
      writeResponse(res, await store.createPayBand(input, username(req)), true);
    } catch (error) {
      next(error);
    }
  });
  router.patch("/pay-bands/:id", async (req, res, next) => {
    try {
      const id = parseId(req.params.id);
      const input = nameInput(req.body, 50);
      if (!id || !input) {
        res
          .status(400)
          .json({ error: "A valid pay band ID and name of 1–50 characters are required." });
        return;
      }
      writeResponse(res, await store.updatePayBand(id, input, username(req)), false);
    } catch (error) {
      next(error);
    }
  });
  router.delete("/pay-bands/:id", async (req, res, next) => {
    try {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: "Invalid pay band ID." });
        return;
      }
      const result = await store.removePayBand(id, username(req));
      if (result.status === "not_found") {
        res.status(404).json({ error: "Pay band not found." });
        return;
      }
      if (result.status === "in_use") {
        res.status(409).json({
          error: `Cannot delete pay band: linked to ${result.roleCount} roles and ${result.personCount} employees.`,
        });
        return;
      }
      res.status(204).send();
    } catch (error) {
      next(error);
    }
  });
  router.post("/disciplines", async (req, res, next) => {
    try {
      const input = nameInput(req.body);
      if (!input) {
        res.status(400).json({ error: "A discipline name of 1–100 characters is required." });
        return;
      }
      writeResponse(res, await store.createDiscipline(input, username(req)), true);
    } catch (error) {
      next(error);
    }
  });
  router.patch("/disciplines/:id", async (req, res, next) => {
    try {
      const id = parseId(req.params.id);
      const input = nameInput(req.body);
      if (!id || !input) {
        res
          .status(400)
          .json({ error: "A valid discipline ID and name of 1–100 characters are required." });
        return;
      }
      writeResponse(res, await store.updateDiscipline(id, input, username(req)), false);
    } catch (error) {
      next(error);
    }
  });
  router.delete("/disciplines/:id", async (req, res, next) => {
    try {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: "Invalid discipline ID." });
        return;
      }
      const result = await store.removeDiscipline(id, username(req));
      if (result.status === "not_found") {
        res.status(404).json({ error: "Discipline not found." });
        return;
      }
      if (result.status === "in_use") {
        res.status(409).json({
          error: `Cannot delete discipline: linked to ${result.competencyCount} competencies, ${result.roleCount} roles and ${result.personCount} employees.`,
        });
        return;
      }
      res.status(204).send();
    } catch (error) {
      next(error);
    }
  });
  router.post("/competencies", async (req, res, next) => {
    try {
      const input = competencyInput(req.body);
      if (!input) {
        res
          .status(400)
          .json({ error: "A competency name of 1–100 characters and a discipline are required." });
        return;
      }
      writeResponse(res, await store.createCompetency(input, username(req)), true);
    } catch (error) {
      next(error);
    }
  });
  router.patch("/competencies/:id", async (req, res, next) => {
    try {
      const id = parseId(req.params.id);
      const input = competencyInput(req.body);
      if (!id || !input) {
        res.status(400).json({
          error: "A valid competency ID, name of 1–100 characters and a discipline are required.",
        });
        return;
      }
      writeResponse(res, await store.updateCompetency(id, input, username(req)), false);
    } catch (error) {
      next(error);
    }
  });
  router.delete("/competencies/:id", async (req, res, next) => {
    try {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: "Invalid competency ID." });
        return;
      }
      const result = await store.removeCompetency(id, username(req));
      if (result.status === "not_found") {
        res.status(404).json({ error: "Competency not found." });
        return;
      }
      if (result.status === "in_use") {
        res.status(409).json({
          error: `Cannot delete competency: linked to ${result.roleCount} roles and ${result.personCount} employees.`,
        });
        return;
      }
      res.status(204).send();
    } catch (error) {
      next(error);
    }
  });
  return router;
}
