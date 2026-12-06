import express from "express";
import { createHmac } from "node:crypto";
import type { EmailEventType, PushConfiguration } from "@nlistly/shared";
import { PUSH_EVENT_TYPES } from "@nlistly/shared";
import type { PushApplicationRoutes, PushRouteGuards } from "./application.js";
import { PushError } from "./errors.js";
import type { PushBinding } from "./store.js";
import {
  validateBrowserSubscription,
  validatePushEndpoint,
  validatePushEvents,
} from "./validation.js";

const bodyLabels: Record<EmailEventType, string> = {
  panel_assigned: "You have an interview assignment.",
  screen_cvs: "You have CVs to screen.",
  publish_notes: "You have interview notes to complete.",
  review_results: "You have interview results to review.",
  final_assessments: "You have final assessments to complete.",
  offer_updates: "You have an offer update to review.",
  induction_work: "You have induction work to review.",
};
function safeTaskPath(path: string): boolean {
  return (
    /^\/(?:interviews|rar|final-assessments|offers|induction)\/[1-9][0-9]{0,9}$/.test(path) ||
    /^\/interview-review\/(?:technical|soft-skills)\/[1-9][0-9]{0,9}$/.test(path)
  );
}

// The SID hash is already a process-secret HMAC. Derive a purpose-bound public
// precondition that also changes when a namecode resolves another employee.
function sessionEpoch(binding: PushBinding, employeeId: number): string {
  return createHmac("sha256", binding.hash).update(`push-employee:${employeeId}`).digest("hex");
}

export function createPushRouter(deps: PushApplicationRoutes & PushRouteGuards) {
  const router = express.Router();
  const clock = deps.clock ?? (() => new Date());
  type MutationBinding = PushBinding & {
    expectedEmployeeId: number;
    isCurrent: () => Promise<boolean>;
  };
  const mutationBindings = new WeakMap<express.Request, MutationBinding>();
  function mutationBinding(request: express.Request): MutationBinding {
    const binding = mutationBindings.get(request);
    if (!binding) throw new PushError(409, "Check notification settings for your current sign-in.");
    return binding;
  }
  router.use((_request, response, next) => {
    response.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    next();
  });
  router.use(...deps.guards);
  router.use((request, response, next) => {
    if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) {
      const origin = request.get("Origin");
      if (
        request.get("X-Nlistly-Push") !== "1" ||
        (origin && origin !== `${request.protocol}://${request.get("host")}`)
      ) {
        response
          .status(403)
          .json({ error: "A same-origin desktop notification request is required." });
        return;
      }
    }
    next();
  });
  // Cookies can change in another document while an old opt-in awaits browser
  // APIs. This public epoch is a precondition, never authentication.
  router.use(async (request, _response, next) => {
    if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) {
      const expected = request.get("X-Nlistly-Push-Session");
      if (!expected || !/^[a-f0-9]{64}$/.test(expected))
        throw new PushError(409, "Check notification settings for your current sign-in.");
      const binding = await deps.sessions.binding(request.sessionID);
      const employeeId = await deps.store.currentActorId(deps.username(request));
      if (sessionEpoch(binding, employeeId) !== expected)
        throw new PushError(409, "Check notification settings for your current sign-in.");
      mutationBindings.set(request, {
        ...binding,
        expectedEmployeeId: employeeId,
        isCurrent: async () => {
          const active = await deps.sessions.isActive(binding.hash);
          return active && !request.aborted && !_response.destroyed;
        },
      });
    }
    next();
  });
  router.use(express.json({ limit: "16kb" }));
  router.get("/", async (request, response) => {
    const employeeId = await deps.store.currentActorId(deps.username(request));
    const binding = deps.config.enabled ? await deps.sessions.binding(request.sessionID) : null;
    const configuration: PushConfiguration = {
      enabled: deps.config.enabled,
      publicKey: deps.config.enabled ? deps.config.vapid.publicKey : null,
      sessionEpoch: binding ? sessionEpoch(binding, employeeId) : null,
      employeeId: deps.config.enabled ? employeeId : null,
    };
    response.json(configuration);
  });
  router.post("/subscription/status", async (request, response) => {
    const endpoint = validatePushEndpoint(
      (request.body as Record<string, unknown> | undefined)?.endpoint
    );
    if (!deps.config.enabled) {
      response.json({
        subscribed: false,
        events: PUSH_EVENT_TYPES.filter((type) => type !== "induction_work"),
      });
      return;
    }
    const binding = mutationBinding(request);
    response.json(await deps.store.status(deps.username(request), binding, endpoint, clock()));
  });
  router.put("/subscription", async (request, response) => {
    if (!deps.config.enabled)
      throw new PushError(503, "Desktop notification delivery is disabled.");
    const input = request.body as Record<string, unknown> | undefined;
    const subscription = validateBrowserSubscription(input?.subscription);
    const events = validatePushEvents(input?.events);
    const binding = mutationBinding(request);
    response.json(
      await deps.store.subscribe(deps.username(request), binding, subscription, events, clock())
    );
  });
  router.delete("/subscription", async (request, response) => {
    const endpoint = validatePushEndpoint(
      (request.body as Record<string, unknown> | undefined)?.endpoint
    );
    const binding = mutationBinding(request);
    await deps.store.unsubscribe(deps.username(request), binding, endpoint);
    response.status(204).end();
  });
  router.get("/deliveries/:id", async (request, response) => {
    if (!deps.config.enabled) {
      response.status(404).end();
      return;
    }
    const binding = await deps.sessions.binding(request.sessionID);
    const current = await deps.store.deliveryForSession(
      deps.username(request),
      binding,
      String(request.params.id),
      clock()
    );
    const task = current ? await deps.domain.revalidate(current.task) : null;
    if (!current || !task || !safeTaskPath(task.path)) {
      response.status(404).end();
      return;
    }
    // Recheck session/subscription after potentially slow workflow reads. No raw
    // applicant, assessment or provider data enters an OS notification payload.
    const subscription = await deps.store.currentSubscription(
      current.subscription.id,
      current.subscription.revision,
      clock(),
      current.task.type === "induction_work" ? (current.task.key.split(":")[2] ?? "") : undefined
    );
    if (
      !(await deps.sessions.isActive(binding.hash)) ||
      !subscription ||
      !subscription.events.includes(current.task.type)
    ) {
      response.status(404).end();
      return;
    }
    response.json({
      title: "Nlistly",
      body: `${bodyLabels[current.task.type]} Open Nlistly to view your task.`,
      url: task.path,
      tag: `nlistly-${request.params.id}`,
    });
  });
  router.use(
    (
      error: unknown,
      _request: express.Request,
      response: express.Response,
      _next: express.NextFunction
    ) => {
      if (error instanceof PushError) {
        response.status(error.status).json({ error: error.message });
        return;
      }
      const type = error && typeof error === "object" && "type" in error ? error.type : undefined;
      if (type === "entity.too.large") {
        response.status(413).json({ error: "Desktop notification input is too large." });
        return;
      }
      if (
        typeof type === "string" &&
        [
          "entity.parse.failed",
          "request.aborted",
          "request.size.invalid",
          "encoding.unsupported",
          "charset.unsupported",
        ].includes(type)
      ) {
        response.status(400).json({ error: "Invalid desktop notification input." });
        return;
      }
      response.status(500).json({ error: "Unable to process desktop notifications. Try again." });
    }
  );
  return router;
}
