import { Router, type Request, type RequestHandler } from "express";
import type { GraduateStore } from "../../db/graduates/store.js";
import { currentOperationalScope } from "../../db/scope/operationalScope.js";
import { CapabilityError } from "../capability/capabilityError.js";
import { parseGraduateCommand } from "./input.js";

export function graduateRoutes(
  store: GraduateStore,
  username: (request: Request) => string,
  manage: RequestHandler
) {
  const router = Router();
  function expectedActor(req: Request) {
    const actor = currentOperationalScope()?.actorEmployeeId;
    if (actor === undefined || req.get("X-Expected-Employee-Id") !== String(actor))
      throw new CapabilityError(
        403,
        "graduate_actor_changed",
        "Your employee account changed. Reload and try again."
      );
    return actor;
  }
  router.get("/", manage, async (req, res) => {
    res.json(await store.workspace(username(req), expectedActor(req)));
  });
  router.post("/commands", manage, async (req, res) => {
    const command = parseGraduateCommand(req.body);
    if (!command)
      throw new CapabilityError(
        400,
        "graduate_invalid_input",
        "Check the graduate workflow input."
      );
    res.json({ id: await store.run(username(req), command, expectedActor(req)) });
  });
  return router;
}
