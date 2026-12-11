import { Router, type Request, type RequestHandler, type Response } from "express";
import type { EmailEventType, EmailMode, EmailSettings } from "@nlistly/shared";
import {
  type EmailAdminStore,
  validateEventSetting,
  validateTemplate,
  EmailSettingConflict,
  EmailSettingForbidden,
} from "./settingsStore.js";
import { type EmailStore } from "./store.js";
import { DIGEST_CONTENT, EVENT_TYPES } from "./settings.js";
import { renderEmail } from "./templates.js";
import { nextRun } from "./schedule.js";
export interface NotificationRouteDependencies {
  /** Existing application authentication AND administrator guards; no new authority is inferred here. */
  guards: readonly RequestHandler[];
  writeGuards: readonly RequestHandler[];
  username(req: Request): string;
  store: EmailAdminStore;
  deliveries: Pick<EmailStore, "deliveries">;
  services: { mode: EmailMode; appUrl: string; getTimeZone(): Promise<string>; clock?: () => Date };
}
export function createNotificationRouter(deps: NotificationRouteDependencies): Router {
  if (!deps.guards.length || !deps.writeGuards.length)
    throw new Error("Email router requires existing administrator and write guards");
  const router = Router();
  const base = "/api/admin/email";
  router.use(base, ...deps.guards);
  function failed(res: Response, error: unknown) {
    if (error instanceof EmailSettingForbidden)
      return res.status(403).json({ error: error.message });
    if (error instanceof EmailSettingConflict)
      return res.status(409).json({ error: error.message });
    return res.status(500).json({ error: "Unable to process email settings. Try again." });
  }
  async function settings(): Promise<EmailSettings> {
    const [stored, timeZone] = await Promise.all([deps.store.read(), deps.services.getTimeZone()]);
    const now = deps.services.clock?.() ?? new Date();
    const nextRuns: Record<string, string | null> = {
      digest: nextRun(stored.template.digest, now, timeZone)?.toISOString() ?? null,
    };
    for (const event of stored.events)
      nextRuns[event.type] = event.enabled
        ? (nextRun(
            event.cadence === "digest" ? stored.template.digest : event,
            now,
            timeZone
          )?.toISOString() ?? null)
        : null;
    return { ...stored, timeZone, mode: deps.services.mode, nextRuns };
  }
  router.get(`${base}/settings`, async (_req, res) => {
    try {
      res.json(await settings());
    } catch (error) {
      failed(res, error);
    }
  });
  router.put(`${base}/events/:type`, ...deps.writeGuards, async (req, res) => {
    const type = req.params.type as EmailEventType;
    let input;
    try {
      input = validateEventSetting(type, req.body);
    } catch (error) {
      res
        .status(400)
        .json({ error: error instanceof Error ? error.message : "Invalid event settings" });
      return;
    }
    try {
      res.json(await deps.store.saveEvent(type, input, deps.username(req)));
    } catch (error) {
      failed(res, error);
    }
  });
  router.put(`${base}/template`, ...deps.writeGuards, async (req, res) => {
    let input;
    try {
      input = validateTemplate(req.body);
    } catch (error) {
      res
        .status(400)
        .json({ error: error instanceof Error ? error.message : "Invalid email template" });
      return;
    }
    try {
      res.json(await deps.store.saveTemplate(input, deps.username(req)));
    } catch (error) {
      failed(res, error);
    }
  });
  /** Fictional preview ONLY. This router has no SMTP/send dependency or real test-send endpoint. */
  router.post(`${base}/preview`, async (req, res) => {
    const body = req.body;
    if (
      !body ||
      !EVENT_TYPES.includes(body.type) ||
      Object.keys(body).some((key) => !["type", "event", "template"].includes(key))
    ) {
      res.status(400).json({ error: "Choose an event for a fictional preview only." });
      return;
    }
    try {
      const stored = await deps.store.read();
      let event;
      let template;
      try {
        event = body.event
          ? validateEventSetting(body.type, body.event)
          : stored.events.find((e) => e.type === body.type);
        template = body.template ? validateTemplate(body.template) : stored.template;
        if (!event) throw new Error("Unknown event");
      } catch (error) {
        res.status(400).json({ error: error instanceof Error ? error.message : "Invalid preview" });
        return;
      }
      const induction = body.type === "induction_work";
      const preview = renderEmail(induction ? DIGEST_CONTENT : event, template, {
        recipientName: "Alex Example",
        eventName: induction ? "digest" : body.type.replace(/_/g, " "),
        items: induction
          ? [{ title: "Outstanding induction work - Induction #123", path: "/induction/123" }]
          : [{ title: "Fictional recruitment action - no personal data", path: "/" }],
        appUrl: deps.services.appUrl,
      });
      res.json({
        subject: preview.subject,
        html: preview.html.replace(
          /<img[^>]*src="cid:nlistly-logo"[^>]*>/,
          template.logo
            ? `<img width="160" alt="Logo" src="data:${template.logo.mime};base64,${template.logo.base64}">`
            : ""
        ),
        text: preview.text,
      });
    } catch (error) {
      failed(res, error);
    }
  });
  router.get(`${base}/deliveries`, async (_req, res) => {
    try {
      res.json({ deliveries: await deps.deliveries.deliveries(50) });
    } catch (error) {
      failed(res, error);
    }
  });
  return router;
}
