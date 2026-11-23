import express from "express";
import type { InterviewJobStore } from "../../db/recruitment/interviewJob.js";

export type InterviewJobRouteDependencies = {
  store: InterviewJobStore;
  requireAuthentication: express.RequestHandler;
  username: (req: express.Request) => string;
  readSnapshot: <T>(username: string, action: () => Promise<T>) => Promise<T>;
};

export function createInterviewJobRoutes({
  store,
  requireAuthentication,
  username,
  readSnapshot,
}: InterviewJobRouteDependencies) {
  const router = express.Router();
  router.get("/:id/job-summary", requireAuthentication, async (req, res, next) => {
    res.set("Cache-Control", "no-store");
    try {
      const rawId = req.params.id;
      if (
        typeof rawId !== "string" ||
        !/^[1-9][0-9]*$/.test(rawId) ||
        !Number.isSafeInteger(Number(rawId))
      ) {
        res.status(400).json({ error: "Invalid interview identifier." });
        return;
      }
      if (Object.keys(req.query).length) {
        res.status(400).json({ error: "This read does not accept query parameters." });
        return;
      }
      const actor = username(req);
      const summary = await readSnapshot(actor, () => store.get(Number(rawId), actor));
      if (!summary) {
        res.status(404).json({ error: "Interview job summary not found." });
        return;
      }
      res.json(summary);
    } catch (error) {
      next(error);
    }
  });
  return router;
}
