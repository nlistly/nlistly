import { it, expect, vi } from "vitest";
import { createEmailScheduler, type EmailSchedulerDependencies } from "../scheduler.js";
import { defaultEvent, defaultTemplate } from "../settings.js";
it("rolls up only supplied named owners, dedupes task refs, and uses one organisation/digest date window", async () => {
  const events = [
    { ...defaultEvent("screen_cvs"), enabled: true, includeInDigest: true },
    { ...defaultEvent("review_results"), enabled: true, cadence: "digest" as const },
  ];
  const template = defaultTemplate();
  template.digest = { cadence: "daily", time: "09:00", weekday: 1 };
  const enqueue = vi.fn<EmailSchedulerDependencies["store"]["enqueue"]>().mockResolvedValue(true);
  const readTasks = vi.fn<EmailSchedulerDependencies["readTasks"]>(async (type) =>
    type === "screen_cvs"
      ? [
          { type, key: "rar:1", recipientId: 12 },
          { type, key: "rar:1", recipientId: 12 },
        ]
      : [{ type, key: "rar:2", recipientId: 21 }]
  );
  const scheduler = createEmailScheduler({
    mode: "live",
    store: { enqueue },
    loadSettings: async () => ({ timeZone: "Australia/Adelaide", events, template }),
    readTasks,
  });
  expect(await scheduler.tick(new Date("2026-10-04T22:35:00Z"))).toBe(3);
  expect(
    enqueue.mock.calls.map((c) => [
      c[0].eventType,
      c[0].recipientId,
      c[0].windowKey,
      c[0].tasks.length,
    ])
  ).toEqual([
    ["screen_cvs", 12, "Australia/Adelaide:2026-10-05", 1],
    ["digest", 12, "Australia/Adelaide:2026-10-05", 1],
    ["digest", 21, "Australia/Adelaide:2026-10-05", 1],
  ]);
  enqueue.mockClear();
  expect(await scheduler.tick(new Date("2026-10-05T04:00:00Z"))).toBe(0);
  expect(enqueue).not.toHaveBeenCalled();
});
