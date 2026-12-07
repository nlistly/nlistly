import express from "express";
import { isCalendarDate, OFFER_MESSAGE_MAX_LENGTH, type OfferEventInput } from "@nlistly/shared";
import type { OfferStore } from "../../db/recruitment/offers.js";
import { chatId } from "./interviewChatRoutes.js";
export function createOfferRoutes({
  store,
  requireAuthentication,
  requirePermission,
  username,
}: {
  store: OfferStore;
  requireAuthentication: express.RequestHandler;
  requirePermission: express.RequestHandler;
  username: (req: express.Request) => string;
}) {
  const router = express.Router();
  router.use("/:id/offer", requireAuthentication, requirePermission, (req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (!chatId(req.params.id)) {
      res.status(400).json({ error: "Invalid applicant ID." });
      return;
    }
    next();
  });
  router.get("/:id/offer", async (req, res, next) => {
    try {
      const result = await store.get(Number(req.params.id));
      if (!result) {
        res.status(404).json({ error: "Offer not found." });
        return;
      }
      res.json(result);
    } catch (error) {
      next(error);
    }
  });
  router.post("/:id/offer/events", async (req, res, next) => {
    try {
      if (req.get("sec-fetch-site") === "cross-site") {
        res.status(403).json({ error: "Cross-site offer writes are not allowed." });
        return;
      }
      const input = req.body as Record<string, unknown> | undefined;
      if (
        !req.is("application/json") ||
        !input ||
        typeof input !== "object" ||
        Array.isArray(input) ||
        Object.keys(input).some(
          (key) => !["kind", "body", "requestId", "plannedEmploymentStartDate"].includes(key)
        ) ||
        (input.kind !== "accepted" &&
          input.kind !== "declined" &&
          input.kind !== "negotiating" &&
          input.kind !== "message") ||
        typeof input.body !== "string" ||
        input.body.trim().length > OFFER_MESSAGE_MAX_LENGTH ||
        ((input.kind === "message" || input.kind === "negotiating") && !input.body.trim()) ||
        typeof input.requestId !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          input.requestId
        )
      ) {
        res.status(400).json({
          error:
            "Select an offer action and supply a valid message and retry ID (maximum 2000 characters).",
        });
        return;
      }
      const { kind, plannedEmploymentStartDate } = input;
      const base = { body: input.body.trim(), requestId: input.requestId };
      let command: OfferEventInput;
      if (kind === "accepted") {
        if (!isCalendarDate(plannedEmploymentStartDate)) {
          res.status(400).json({ error: "Enter a valid employment start date (YYYY-MM-DD)." });
          return;
        }
        command = { ...base, kind, plannedEmploymentStartDate };
      } else {
        if (Object.hasOwn(input, "plannedEmploymentStartDate")) {
          res.status(400).json({ error: "Employment start date is only allowed for acceptance." });
          return;
        }
        command = { ...base, kind };
      }
      await store.record(Number(req.params.id), command, username(req));
      res.status(201).json({ ok: true });
    } catch (error) {
      next(error);
    }
  });
  router.post("/:id/offer/read", async (req, res, next) => {
    try {
      if (req.get("sec-fetch-site") === "cross-site") {
        res.status(403).json({ error: "Cross-site offer writes are not allowed." });
        return;
      }
      const eventId = req.body?.eventId;
      if (
        !req.is("application/json") ||
        !Number.isInteger(eventId) ||
        eventId < 1 ||
        eventId > 4294967295 ||
        Object.keys(req.body).length !== 1
      ) {
        res.status(400).json({ error: "A valid offer update ID is required." });
        return;
      }
      await store.markRead(Number(req.params.id), eventId, username(req));
      res.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });
  return router;
}
