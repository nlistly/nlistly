import express from "express";
import type { InterviewChatStore } from "../../db/recruitment/interviewChat.js";
import { validChatInput } from "../../db/recruitment/interviewChat.js";

type Dependencies = {
  store: InterviewChatStore;
  requireAuthentication: express.RequestHandler;
  username: (req: express.Request) => string;
};

export function chatId(raw: unknown, zero = false): number | undefined {
  if (typeof raw !== "string" || !(zero ? /^(0|[1-9][0-9]*)$/ : /^[1-9][0-9]*$/).test(raw))
    return undefined;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value <= 4294967295 ? value : undefined;
}

/** Short authenticated reads avoid stale socket authority and proxy timeouts. */
export function createInterviewChatRoutes({
  store,
  requireAuthentication,
  username,
}: Dependencies) {
  const router = express.Router();
  router.use("/:id/chat", requireAuthentication, (req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (chatId(req.params.id) === undefined) {
      res.status(400).json({ error: "Invalid interview ID." });
      return;
    }
    next();
  });
  router.get("/:id/chat", async (req, res, next) => {
    try {
      const after = req.query.after === undefined ? 0 : chatId(req.query.after, true);
      if (after === undefined || Object.keys(req.query).some((key) => key !== "after")) {
        res.status(400).json({ error: "A valid message cursor is required." });
        return;
      }
      const state = await store.list(Number(req.params.id), username(req), after);
      if (!state) {
        res.status(404).json({ error: "Interview not found." });
        return;
      }
      res.json(state);
    } catch (error) {
      next(error);
    }
  });
  router.post("/:id/chat", async (req, res, next) => {
    try {
      if (req.get("sec-fetch-site") === "cross-site") {
        res.status(403).json({ error: "Cross-site chat writes are not allowed." });
        return;
      }
      if (
        !req.is("application/json") ||
        Object.keys(req.query).length ||
        !validChatInput(req.body)
      ) {
        res.status(400).json({
          error: "A plain-text message of 1–2000 characters and a valid retry ID are required.",
        });
        return;
      }
      const message = await store.send(Number(req.params.id), username(req), req.body);
      if (!message) {
        res.status(404).json({ error: "Interview not found." });
        return;
      }
      res.status(201).json(message);
    } catch (error) {
      next(error);
    }
  });
  router.post("/:id/chat/read", async (req, res, next) => {
    try {
      if (req.get("sec-fetch-site") === "cross-site") {
        res.status(403).json({ error: "Cross-site chat writes are not allowed." });
        return;
      }
      const body = req.body as { messageId?: unknown } | undefined;
      if (
        !req.is("application/json") ||
        Object.keys(req.query).length ||
        !body ||
        Object.keys(body).length !== 1 ||
        typeof body.messageId !== "number" ||
        !Number.isInteger(body.messageId) ||
        body.messageId < 1 ||
        body.messageId > 4294967295
      ) {
        res.status(400).json({ error: "A valid message ID is required." });
        return;
      }
      const lastReadMessageId = await store.markRead(
        Number(req.params.id),
        username(req),
        body.messageId
      );
      if (lastReadMessageId === undefined) {
        res.status(404).json({ error: "Interview not found." });
        return;
      }
      res.json({ lastReadMessageId });
    } catch (error) {
      next(error);
    }
  });
  return router;
}
