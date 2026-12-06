import { Router, type Request, type RequestHandler } from "express";
import type { InductionStore } from "../../db/induction/store.js";
import * as p from "./input.js";
export function inductionAdminRoutes(
  store: InductionStore,
  username: (request: Request) => string
) {
  const router = Router();
  router.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  const handle =
    (action: (request: Request, name: string) => Promise<unknown>): RequestHandler =>
    async (req, res, next) => {
      try {
        res.json(await action(req, username(req)));
      } catch (error) {
        next(error);
      }
    };
  const category = { name: p.text(100), sortOrder: p.int(0, 1_000_000), enabled: p.bool };
  const template = {
    title: p.text(200),
    description: p.nullable(p.text(4000, 0)),
    phase: p.phase,
    enabled: p.bool,
    categoryId: p.id,
    targets: (value: unknown) =>
      p.body(value, { roleIds: p.ids, disciplineIds: p.ids, teamIds: p.ids }),
  };
  const cohort = { name: p.text(150), plannedInductionStartDate: p.date };
  router.get(
    "/settings",
    handle((_req, name) => store.settings(name))
  );
  router.post(
    "/categories",
    handle((req, name) => store.saveCategory(name, p.body(req.body, category)))
  );
  router.patch(
    "/categories/:id",
    handle((req, name) => {
      const { expectedVersion, ...input } = p.body(req.body, {
        ...category,
        expectedVersion: p.id,
      });
      return store.saveCategory(name, input, p.pathId(req.params.id), expectedVersion);
    })
  );
  router.post(
    "/templates",
    handle((req, name) => store.saveTemplate(name, p.body(req.body, template)))
  );
  router.patch(
    "/templates/:id",
    handle((req, name) => {
      const { expectedVersion, ...input } = p.body(req.body, {
        ...template,
        expectedVersion: p.id,
      });
      return store.saveTemplate(name, input, p.pathId(req.params.id), expectedVersion);
    })
  );
  router.post(
    "/cohorts",
    handle((req, name) => store.saveCohort(name, p.body(req.body, cohort)))
  );
  router.patch(
    "/cohorts/:id",
    handle((req, name) => {
      const { expectedRevision, ...input } = p.body(req.body, {
        ...cohort,
        expectedRevision: p.id,
      });
      return store.saveCohort(name, input, p.pathId(req.params.id), expectedRevision);
    })
  );
  router.delete(
    "/cohorts/:id",
    handle((req, name) =>
      store.deleteCohort(
        name,
        p.pathId(req.params.id),
        p.body(req.body, { expectedRevision: p.id }).expectedRevision
      )
    )
  );
  return router;
}
