import { expect, it } from "vitest";
import { createEmailScheduler } from "../scheduler.js";
import { defaultEvent, defaultTemplate } from "../settings.js";
import { enqueueEmail, type EmailSqlSession } from "../store.js";

it.each([5000, 5001])(
  "queues one digest for each recipient with %i refs in the first bucket",
  async (size) => {
    const queued: unknown[][] = [];
    const sql: EmailSqlSession = {
      async query(text, values) {
        expect(text).toMatch(/^INSERT INTO email_outbox/);
        queued.push(values!.slice(0, 4));
        return { rows: [{ id: queued.length }], rowCount: 1 };
      },
    };
    const template = defaultTemplate();
    template.digest = { cadence: "daily", time: "09:00", weekday: 1 };
    const scheduler = createEmailScheduler({
      mode: "preview",
      store: { enqueue: (input) => enqueueEmail(sql, input) },
      loadSettings: async () => ({
        timeZone: "Australia/Adelaide",
        events: [{ ...defaultEvent("induction_work"), enabled: true, cadence: "digest" }],
        template,
      }),
      readTasks: async (type) => [
        ...Array.from({ length: size }, (_, index) => ({
          type,
          key: String(index + 1),
          recipientId: 12,
        })),
        { type, key: "1", recipientId: 21 },
      ],
    });

    const [tick] = await Promise.allSettled([scheduler.tick(new Date("2026-10-04T22:35:00Z"))]);
    expect({ tick, queued }).toEqual({
      tick: { status: "fulfilled", value: 2 },
      queued: [
        ["digest", 12, "digest", "Australia/Adelaide:2026-10-05"],
        ["digest", 21, "digest", "Australia/Adelaide:2026-10-05"],
      ],
    });
  }
);
