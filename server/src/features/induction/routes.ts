import { Router, type Request, type RequestHandler } from "express";
import { INDUCTION_NOTE_MAX_LENGTH } from "@nlistly/shared";
import type { InductionStore } from "../../db/induction/store.js";
import * as parse from "./input.js";
export function inductionRoutes(store: InductionStore, username: (request: Request) => string) {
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
  router.get(
    "/manual/employee-options",
    handle((req, name) => store.manualOptions(name, parse.query(req.originalUrl, parse.pageFields)))
  );
  router.post(
    "/manual",
    handle((req, name) =>
      store.manual(
        name,
        parse.body(req.body, {
          employeeId: parse.id,
          cohortId: parse.id,
          plannedEmploymentStartDate: parse.optional(parse.date),
        })
      )
    )
  );
  const id = (req: Request) => parse.pathId(req.params.id);
  const placement = (value: unknown) =>
    parse.body(value, {
      plannedEmploymentStartDate: parse.optional(parse.date),
      orgUnitId: parse.id,
      roleId: parse.nullable(parse.id),
      teamId: parse.nullable(parse.id),
    });
  const token = parse.text(64, 64);
  const noteBody = parse.text(INDUCTION_NOTE_MAX_LENGTH);
  router.get(
    "/preferences/email",
    handle((_req, name) => store.emailPreference(name))
  );
  router.put(
    "/preferences/email",
    handle((req, name) =>
      store.saveEmailPreference(name, parse.body(req.body, { enabled: parse.bool }).enabled)
    )
  );
  router.get(
    "/cohorts",
    handle((req, name) =>
      store.cohorts(
        name,
        parse.query(req.originalUrl, {
          ...parse.pageFields,
          date: parse.optional(parse.choice(["scheduled", "unset"])),
          members: parse.optional(parse.choice(["present", "empty"])),
          sort: parse.optional(
            parse.choice(["name", "plannedInductionStartDate", "scopedMemberCount"])
          ),
          order: parse.optional(parse.choice(["asc", "desc"])),
        })
      )
    )
  );
  router.get(
    "/cohorts/:id/members",
    handle((req, name) =>
      store.members(name, id(req), parse.query(req.originalUrl, parse.listFields))
    )
  );
  router.get(
    "/:id/placement-options",
    handle((req, name) => store.placementOptions(name, id(req)))
  );
  router.patch(
    "/:id/dates",
    handle((req, name) =>
      store.dates(
        name,
        id(req),
        parse.body(req.body, {
          expectedRevision: parse.id,
          plannedEmploymentStartDate: parse.optional(parse.date),
        })
      )
    )
  );
  router.put(
    "/:id/cohort",
    handle((req, name) =>
      store.cohort(
        name,
        id(req),
        parse.body(req.body, { expectedRevision: parse.id, cohortId: parse.nullable(parse.id) })
      )
    )
  );
  router.post(
    "/:id/placement/preview",
    handle((req, name) =>
      store.previewPlacement(name, id(req), parse.body(req.body, { placement }).placement)
    )
  );
  router.post(
    "/:id/placement/confirm",
    handle((req, name) => {
      const input = parse.body(req.body, { placement, previewToken: token });
      return store.confirmPlacement(name, id(req), input.placement, input.previewToken);
    })
  );
  router.post(
    "/:id/reopen/preview",
    handle((req, name) => {
      parse.body(req.body, {});
      return store.previewReopen(name, id(req));
    })
  );
  router.post(
    "/:id/reopen/confirm",
    handle((req, name) => {
      const input = parse.body(req.body, { previewToken: token, reason: parse.reason });
      return store.confirmReopen(name, id(req), input.previewToken, input.reason);
    })
  );
  router.post(
    "/:id/phase",
    handle((req, name) =>
      store.phase(
        name,
        id(req),
        parse.body(req.body, {
          expectedRevision: parse.id,
          to: parse.phase,
          reason: parse.optional(parse.reason),
        })
      )
    )
  );
  router.put(
    "/:id/tasks/:taskId/state",
    handle((req, name) =>
      store.task(
        name,
        id(req),
        parse.pathId(req.params.taskId),
        parse.body(req.body, {
          expectedRevision: parse.id,
          state: parse.choice(["pending", "done", "not_applicable"]),
          reason: parse.optional(parse.reason),
        })
      )
    )
  );
  router.post(
    "/:id/complete",
    handle((req, name) => {
      const input = parse.body(req.body, {
        expectedRevision: parse.id,
        emptyChecklistReason: parse.optional(parse.reason),
      });
      return store.close(
        name,
        id(req),
        input.expectedRevision,
        "completed",
        input.emptyChecklistReason
      );
    })
  );
  router.post(
    "/:id/cancel",
    handle((req, name) => {
      const input = parse.body(req.body, { expectedRevision: parse.id, reason: parse.reason });
      return store.close(name, id(req), input.expectedRevision, "cancelled", input.reason);
    })
  );
  router.post(
    "/:id/notes",
    handle((req, name) =>
      store.note(name, id(req), { kind: "add", ...parse.body(req.body, { body: noteBody }) })
    )
  );
  router.patch(
    "/:id/notes/:noteId",
    handle((req, name) =>
      store.note(name, id(req), {
        kind: "edit",
        noteId: parse.pathId(req.params.noteId),
        ...parse.body(req.body, { body: noteBody, expectedEditedAt: parse.instant }),
      })
    )
  );
  router.delete(
    "/:id/notes/:noteId",
    handle((req, name) =>
      store.note(name, id(req), {
        kind: "delete",
        noteId: parse.pathId(req.params.noteId),
        ...parse.body(req.body, { expectedEditedAt: parse.instant }),
      })
    )
  );
  router.get(
    "/",
    handle((req, name) => store.list(name, parse.query(req.originalUrl, parse.listFields)))
  );
  router.get(
    "/:id",
    handle((req, name) => store.detail(name, parse.pathId(req.params.id)))
  );
  return router;
}
