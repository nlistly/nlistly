import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EMAIL_EVENT_TYPES,
  type EmailDeliveryState,
  type EmailTask,
  type EmailEventType,
} from "@nlistly/shared";
import { validateEventSetting, validateTemplate } from "../settingsStore.js";
import { createNotificationLoop } from "../runtime.js";
import { createEmailScheduler } from "../scheduler.js";
import {
  createEmailWorker,
  type LoadedEmailSettings,
  type RevalidatedEmailTask,
} from "../worker.js";
import { SendFailure } from "../transport.js";
import { defaultEvent, defaultTemplate } from "../settings.js";
import type { ClaimedEmail, EmailStore } from "../store.js";

const RECRUITMENT_EVENT_TYPES = EMAIL_EVENT_TYPES.filter((type) => type !== "induction_work");

function burst(people = 1200, types: readonly EmailEventType[] = ["publish_notes"]) {
  const settings: LoadedEmailSettings = {
    timeZone: "Australia/Adelaide",
    events: types.map((type) =>
      validateEventSetting(type, {
        ...defaultEvent(type),
        enabled: true,
        cadence: "daily",
        includeInDigest: true,
      })
    ),
    template: validateTemplate({
      ...defaultTemplate(),
      digest: { cadence: "daily", time: "09:00", weekday: 1 },
    }),
  };
  const tasks: EmailTask[] = types.flatMap((type) =>
    Array.from({ length: people }, (_, i) => ({ type, key: String(i + 1), recipientId: i + 1 }))
  );
  const rows: (ClaimedEmail & { available: number; leaseUntil: number })[] = [];
  const keys = new Set<string>();
  const claims: { instant: number; limit: number | undefined; id: number }[] = [];
  const store: EmailStore = {
    async enqueue(input) {
      const key = JSON.stringify([
        input.eventType,
        input.eventKey,
        input.recipientId,
        input.windowKey,
      ]);
      if (keys.has(key)) return false;
      keys.add(key);
      rows.push({
        id: rows.length + 1,
        eventType: input.eventType,
        recipientId: input.recipientId,
        tasks: input.tasks,
        windowKey: input.windowKey,
        state: "queued",
        attempts: 0,
        messageId: `<synthetic-${rows.length + 1}@example.test>`,
        createdAt: input.now.toISOString(),
        updatedAt: input.now.toISOString(),
        reason: null,
        leaseToken: "",
        available: +(input.availableAt ?? input.now),
        leaseUntil: 0,
      });
      return true;
    },
    async claim(now, limit) {
      expect(limit).toBe(1);
      expect(rows.filter((row) => row.state === "leased" || row.state === "sending")).toHaveLength(
        0
      );
      const row = rows.find(
        (row) => (row.state === "queued" || row.state === "retry") && row.available <= +now
      );
      if (!row) return [];
      row.state = "leased";
      row.attempts++;
      row.leaseToken = `synthetic-lease-${row.id}-${row.attempts}`;
      row.leaseUntil = +now + 300000;
      claims.push({ instant: +now, limit, id: row.id });
      return [{ ...row }];
    },
    async markSending(id, token, now) {
      const row = rows[id - 1]!;
      if (row.state !== "leased" || row.leaseToken !== token || row.leaseUntil <= +now)
        return false;
      row.state = "sending";
      return true;
    },
    async finish(id, token, state, reason, now, availableAt) {
      const row = rows[id - 1]!;
      if (
        row.leaseToken !== token ||
        !["leased", "sending"].includes(row.state) ||
        row.leaseUntil <= +now
      )
        return false;
      row.state = state;
      row.reason = reason;
      row.updatedAt = now.toISOString();
      row.available = +(availableAt ?? now);
      return true;
    },
    async deliveries() {
      return rows;
    },
  };
  const loadSettings = vi.fn(async () => settings);
  const scheduler = createEmailScheduler({
    mode: "live",
    store,
    loadSettings,
    readTasks: async (type) => tasks.filter((task) => task.type === type),
  });

  const send = vi.fn(async () => ({ state: "accepted" as const }));
  const revalidate = vi.fn(async (task: EmailTask): Promise<RevalidatedEmailTask | null> => ({
    recipient: {
      id: task.recipientId,
      name: "Synthetic Person",
      email: `person${task.recipientId}@example.test`,
      active: true,
    },
    item: { title: "Own notes", path: `/interviews/${task.key}` },
  }));
  const worker = createEmailWorker({
    mode: "live",
    store,
    loadSettings,
    appUrl: "https://example.test",
    transport: { send, close() {} },
    revalidate,
  });
  const onFailure = vi.fn();
  const loop = createNotificationLoop({ mode: "live", scheduler, worker, onFailure });
  const counts = () =>
    rows.reduce<Partial<Record<EmailDeliveryState, number>>>((result, row) => {
      result[row.state] = (result[row.state] ?? 0) + 1;
      return result;
    }, {});
  return {
    settings,
    tasks,
    rows,
    claims,
    store,
    loadSettings,
    scheduler,
    send,
    revalidate,
    worker,
    loop,
    onFailure,
    counts,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("bounded serial notification burst draining", () => {
  it.each([
    { name: "healthy 30/minute acceptance slots", gapMs: 2000, latencyMs: 5 },
    { name: "two-second successful send latency", gapMs: 0, latencyMs: 2000 },
  ])(
    "EMAIL-LOGIC-002: accepts all 2400 current on-time rows with $name",
    async ({ name, gapMs, latencyMs }) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-11-12T22:30:00Z"));
      const f = burst(),
        startedAt = Date.now();
      let nextSlot = startedAt,
        active = 0,
        maximumActive = 0;
      f.send.mockImplementation(async () => {
        maximumActive = Math.max(maximumActive, ++active);
        const slot = Math.max(Date.now(), nextSlot);
        nextSlot = slot + gapMs;
        await new Promise((resolve) => setTimeout(resolve, slot - Date.now() + latencyMs));
        active--;
        return { state: "accepted" };
      });
      try {
        f.loop.start();
        await vi.advanceTimersByTimeAsync(4_900_000);
      } finally {
        await f.loop.stop();
      }
      const dispatchElapsedMs =
        Math.max(...f.rows.map((row) => Date.parse(row.updatedAt))) - startedAt;
      console.info(
        "EMAIL-LOGIC-002 capacity regression",
        JSON.stringify({
          name,
          people: f.tasks.length,
          rows: f.rows.length,
          counts: f.counts(),
          validations: f.revalidate.mock.calls.length,
          sends: f.send.mock.calls.length,
          maximumActive,
          dispatchElapsedMs,
          boundary:
            "actual scheduler/worker/loop; simulated clock, memory queue and successful transport, NOT SQL/SMTP/provider",
        })
      );
      expect(f.rows).toHaveLength(2400);
      expect(f.claims).toHaveLength(2400);
      expect(f.counts()).toEqual({ accepted: 2400 });
      expect(f.send).toHaveBeenCalledTimes(2400);
      expect(f.revalidate).toHaveBeenCalledTimes(2400);
      expect(maximumActive).toBe(1);
      expect(f.rows.every((row) => row.attempts === 1)).toBe(true);
      expect(
        f.claims.every(
          (claim, index) => index === 0 || claim.instant >= Date.parse(f.rows[index - 1]!.updatedAt)
        )
      ).toBe(true);
      expect(dispatchElapsedMs).toBeLessThan(6 * 60 * 60 * 1000);
      expect(f.onFailure).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    },
    30000
  );

  it("derives and drains all six scheduled event types plus one digest for 1200 people inside the six-hour budget", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-12T22:30:00Z"));
    const people = 1200,
      ratePerMinute = 30,
      budgetMs = 6 * 60 * 60 * 1000;
    const expectedRows = people * (RECRUITMENT_EVENT_TYPES.length + 1);
    const idealDrainMs = (expectedRows / ratePerMinute) * 60000;
    expect(RECRUITMENT_EVENT_TYPES).toHaveLength(6);
    expect(expectedRows).toBe(8400);
    expect(idealDrainMs).toBe(16800000);
    expect(budgetMs - idealDrainMs).toBe(4800000);
    const f = burst(people, RECRUITMENT_EVENT_TYPES),
      startedAt = Date.now();
    let nextSlot = startedAt;
    f.send.mockImplementation(async () => {
      const slot = Math.max(Date.now(), nextSlot);
      nextSlot = slot + 60000 / ratePerMinute;
      await new Promise((resolve) => setTimeout(resolve, slot - Date.now() + 5));
      return { state: "accepted" };
    });
    try {
      f.loop.start();
      await vi.advanceTimersByTimeAsync(idealDrainMs + 10000);
    } finally {
      await f.loop.stop();
    }
    expect(f.rows).toHaveLength(expectedRows);
    expect(f.counts()).toEqual({ accepted: expectedRows });
    expect(f.claims).toHaveLength(expectedRows);
    expect(f.send).toHaveBeenCalledTimes(expectedRows);
    expect(f.revalidate).toHaveBeenCalledTimes(people * RECRUITMENT_EVENT_TYPES.length * 2);
    const byEvent = Object.fromEntries(
      [...RECRUITMENT_EVENT_TYPES, "digest"].map((type) => [
        type,
        f.rows.filter((row) => row.eventType === type).length,
      ])
    );
    expect(Object.values(byEvent).every((count) => count === people)).toBe(true);
    expect(
      f.rows
        .filter((row) => row.eventType === "digest")
        .every(
          (row) =>
            row.tasks.length === RECRUITMENT_EVENT_TYPES.length &&
            row.tasks.every((task) => task.recipientId === row.recipientId)
        )
    ).toBe(true);
    expect(
      f.rows.every((row) => row.attempts === 1 && Date.parse(row.createdAt) === startedAt)
    ).toBe(true);
    expect(
      f.claims.every(
        (claim, index) => index === 0 || claim.instant >= Date.parse(f.rows[index - 1]!.updatedAt)
      )
    ).toBe(true);
    const dispatchElapsedMs =
      Math.max(...f.rows.map((row) => Date.parse(row.updatedAt))) - startedAt;
    expect(dispatchElapsedMs).toBeLessThan(budgetMs);
    expect(f.onFailure).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    console.info(
      "EMAIL-LOGIC-002 full scheduled capacity",
      JSON.stringify({
        people,
        eventTypes: RECRUITMENT_EVENT_TYPES,
        expectedRows,
        byEvent,
        accepted: f.counts().accepted,
        idealDrainMs,
        budgetMs,
        nominalHeadroomMs: budgetMs - idealDrainMs,
        dispatchElapsedMs,
        boundary:
          "actual validated settings/scheduler/worker/loop; simulated 30/minute acceptance, memory queue; NOT real SMTP, outage, arbitrary additional work or provider delivery guarantee",
      })
    );
  }, 30000);

  it("does not preclaim work while a rate-window wait is pending, and revalidates the next claim after revocation", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-12T22:30:00Z"));
    const f = burst(2),
      current = f.revalidate.getMockImplementation()!;
    let revoked = false;
    f.revalidate.mockImplementation((task) =>
      revoked && task.recipientId === 2 ? Promise.resolve(null) : current(task)
    );
    f.send.mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60000));
      return { state: "accepted" };
    });
    f.loop.start();
    await vi.advanceTimersByTimeAsync(1);
    expect(f.counts()).toEqual({ sending: 1, queued: 3 });
    expect(f.claims).toHaveLength(1);
    revoked = true;
    try {
      await vi.advanceTimersByTimeAsync(61000);
    } finally {
      await f.loop.stop();
    }
    expect(f.counts()).toEqual({ accepted: 2, cancelled: 2 });
    expect(
      f.rows
        .filter((row) => row.state === "cancelled")
        .every((row) => row.reason === "no_current_relevant_work")
    ).toBe(true);
    expect(f.claims[1]!.instant - f.claims[0]!.instant).toBeGreaterThanOrEqual(60000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not extend original enqueue age when an outage exhausts the remaining dispatch budget", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-12T22:30:00Z"));
    const f = burst(2),
      enqueuedAt = Date.now();
    expect(await f.scheduler.tick()).toBe(4);
    vi.setSystemTime(new Date(enqueuedAt + 6 * 60 * 60 * 1000 - 60000));
    f.send.mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 120000));
      return { state: "accepted" };
    });
    try {
      f.loop.start();
      await vi.advanceTimersByTimeAsync(121000);
    } finally {
      await f.loop.stop();
    }
    expect(f.counts()).toEqual({ accepted: 1, cancelled: 3 });
    expect(f.send).toHaveBeenCalledTimes(1);
    expect(
      f.rows.every((row) => Date.parse(row.createdAt) === enqueuedAt && row.attempts === 1)
    ).toBe(true);
    expect(
      f.rows
        .filter((row) => row.state === "cancelled")
        .every((row) => row.reason === "schedule_window_expired")
    ).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("backs off on an empty queue and a claim error, then resumes current work without leaking the exception", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-12T22:30:00Z"));
    const f = burst(2),
      claim = vi.spyOn(f.store, "claim");
    claim.mockRejectedValueOnce(new Error("private mailbox/token/storage detail"));
    try {
      f.loop.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(claim).toHaveBeenCalledTimes(1);
      expect(f.send).not.toHaveBeenCalled();
      expect(f.onFailure.mock.calls).toEqual([["worker"]]);
      await vi.advanceTimersByTimeAsync(1999);
      expect(claim).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(101);
      expect(f.counts()).toEqual({ accepted: 4 });
      const emptyCalls = claim.mock.calls.length;
      await vi.advanceTimersByTimeAsync(1800);
      expect(claim).toHaveBeenCalledTimes(emptyCalls);
      await vi.advanceTimersByTimeAsync(200);
      expect(claim).toHaveBeenCalledTimes(emptyCalls + 1);
    } finally {
      await f.loop.stop();
    }
    expect(vi.getTimerCount()).toBe(0);
  });

  it("yields to a queued shutdown between backlog claims instead of a microtask-only drain", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-12T22:30:00Z"));
    const f = burst(1200);
    let stopping: Promise<void> | undefined;
    f.send.mockImplementationOnce(async () => {
      setTimeout(() => {
        stopping = f.loop.stop();
      }, 0);
      return { state: "accepted" };
    });
    try {
      f.loop.start();
      await vi.advanceTimersByTimeAsync(100);
      await stopping;
    } finally {
      await f.loop.stop();
    }
    expect(f.claims).toHaveLength(1);
    expect(f.counts()).toEqual({ accepted: 1, queued: 2399 });
    f.loop.start();
    await vi.advanceTimersByTimeAsync(10000);
    expect(f.claims).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("waits only for the current slow SMTP send on stop, never preclaiming the remaining backlog", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-12T22:30:00Z"));
    const f = burst(3);
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    f.send.mockImplementationOnce(async () => {
      await pending;
      return { state: "accepted" };
    });
    f.loop.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.counts()).toEqual({ sending: 1, queued: 5 });
    let stopped = false;
    const stopping = f.loop.stop().then(() => {
      stopped = true;
    });
    try {
      await vi.advanceTimersByTimeAsync(120000);
      expect(stopped).toBe(false);
      expect(f.claims).toHaveLength(1);
    } finally {
      release();
      await stopping;
    }
    expect(f.counts()).toEqual({ accepted: 1, queued: 5 });
    expect(stopped).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("revalidates each backlog claim and never replays ambiguous sends", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-12T22:30:00Z"));
    const f = burst(2);
    const current = f.revalidate.getMockImplementation()!;
    let revoked = false;
    f.revalidate.mockImplementation((task) =>
      revoked && task.recipientId === 2 ? Promise.resolve(null) : current(task)
    );
    f.send.mockImplementationOnce(async () => {
      revoked = true;
      throw new SendFailure("ambiguous", "smtp_outcome_unknown");
    });
    try {
      f.loop.start();
      await vi.advanceTimersByTimeAsync(120000);
    } finally {
      await f.loop.stop();
    }
    expect(f.counts()).toEqual({ ambiguous: 1, cancelled: 2, accepted: 1 });
    expect(
      f.rows
        .filter((row) => row.state === "cancelled")
        .every((row) => row.reason === "no_current_relevant_work")
    ).toBe(true);
    expect(f.claims).toHaveLength(4);
    expect(f.send).toHaveBeenCalledTimes(2);
    expect(f.rows.every((row) => row.attempts === 1)).toBe(true);
  });

  it("still cancels intentionally missed scheduled windows instead of replaying old backlog", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-12T22:30:00Z"));
    const f = burst(2);
    expect(await f.scheduler.tick()).toBe(4);
    vi.setSystemTime(new Date(Date.now() + 6 * 60 * 60 * 1000 + 1));
    try {
      f.loop.start();
      await vi.advanceTimersByTimeAsync(100);
    } finally {
      await f.loop.stop();
    }
    expect(f.counts()).toEqual({ cancelled: 4 });
    expect(f.send).not.toHaveBeenCalled();
    expect(f.rows.every((row) => row.reason === "schedule_window_expired")).toBe(true);
  });
});
