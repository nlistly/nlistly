import { describe, it, expect, vi } from "vitest";
import { createEmailWorker, type EmailTaskRevalidator } from "../worker.js";
import type { ClaimedEmail, EmailStore } from "../store.js";
import type { EmailTransport } from "../transport.js";
import { defaultEvent, defaultTemplate } from "../settings.js";
import { SendFailure } from "../transport.js";
function fixture() {
  const now = new Date("2026-11-01Z");
  const event = { ...defaultEvent("panel_assigned"), enabled: true };
  const row: ClaimedEmail = {
    id: 1,
    eventType: "panel_assigned",
    recipientId: 12,
    tasks: [{ key: "interview:1", type: "panel_assigned", recipientId: 12 }],
    leaseToken: "fixture",
    messageId: "<fixture@example.test>",
    attempts: 1,
    windowKey: "immediate",
    state: "leased",
    reason: null,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };
  const store = {
    enqueue: vi.fn<EmailStore["enqueue"]>(),
    deliveries: vi.fn<EmailStore["deliveries"]>(),
    claim: vi.fn<EmailStore["claim"]>().mockResolvedValue([row]),
    markSending: vi.fn<EmailStore["markSending"]>().mockResolvedValue(true),
    finish: vi.fn<EmailStore["finish"]>().mockResolvedValue(true),
  };
  const transport = {
    send: vi.fn<EmailTransport["send"]>().mockResolvedValue({ state: "accepted" }),
    close: vi.fn(),
  };
  const revalidate = vi.fn<EmailTaskRevalidator>().mockResolvedValue({
    recipient: { id: 12, name: "Sam", email: "sam@example.test", active: true },
    item: { title: "Panel assignment", path: "/interviews/1" },
  });
  const deps = {
    store,
    transport,
    mode: "live" as const,
    appUrl: "https://nlistly.example",
    clock: () => now,
    loadSettings: async () => ({
      timeZone: "Australia/Adelaide",
      events: [event],
      template: defaultTemplate(),
    }),
    revalidate,
  };
  return { deps, row, event, store, transport, revalidate, now };
}
describe("durable email worker", () => {
  it("revalidates current assignment before sending, persists acceptance not delivery and suppresses obsolete work", async () => {
    const f = fixture();
    await createEmailWorker(f.deps).runOnce();
    expect(f.revalidate).toHaveBeenCalledWith(f.row.tasks[0]);
    expect(f.transport.send).toHaveBeenCalledOnce();
    expect(f.store.finish).toHaveBeenCalledWith(1, "fixture", "accepted", null, f.now);
    f.revalidate.mockResolvedValue(null);
    f.transport.send.mockClear();
    await createEmailWorker(f.deps).runOnce();
    expect(f.transport.send).not.toHaveBeenCalled();
    expect(f.store.finish).toHaveBeenLastCalledWith(
      1,
      "fixture",
      "cancelled",
      "no_current_relevant_work",
      f.now
    );
  });
  it("never automatically replays ambiguity, bounds retries, and leaves post-acceptance commit failures for lease recovery", async () => {
    const f = fixture();
    f.transport.send.mockRejectedValue(new SendFailure("ambiguous", "smtp_outcome_unknown"));
    await createEmailWorker(f.deps).runOnce();
    expect(f.store.finish).toHaveBeenLastCalledWith(
      1,
      "fixture",
      "ambiguous",
      "smtp_outcome_unknown",
      f.now
    );
    f.transport.send.mockRejectedValue(new SendFailure("retry", "smtp_transient_rejection"));
    await createEmailWorker(f.deps).runOnce();
    expect(f.store.finish).toHaveBeenLastCalledWith(
      1,
      "fixture",
      "retry",
      "smtp_transient_rejection",
      f.now,
      new Date(+f.now + 30000)
    );
    f.row.attempts = 5;
    await createEmailWorker(f.deps).runOnce();
    expect(f.store.finish).toHaveBeenLastCalledWith(
      1,
      "fixture",
      "failed",
      "retry_limit_reached",
      f.now
    );
    f.transport.send.mockResolvedValue({ state: "accepted" });
    f.store.finish.mockRejectedValue(new Error("commit fixture"));
    await expect(createEmailWorker(f.deps).runOnce()).rejects.toThrow("commit fixture");
  });
  it("discards expired scheduled windows and immediate events whose cadence was changed", async () => {
    const f = fixture();
    f.row.windowKey = "Australia/Adelaide:2026-10-30";
    f.row.createdAt = "2026-10-30T00:00:00Z";
    await createEmailWorker(f.deps).runOnce();
    expect(f.transport.send).not.toHaveBeenCalled();
    expect(f.store.finish).toHaveBeenLastCalledWith(
      1,
      "fixture",
      "cancelled",
      "schedule_window_expired",
      f.now
    );
    f.row.windowKey = "immediate";
    f.event.cadence = "daily";
    await createEmailWorker(f.deps).runOnce();
    expect(f.transport.send).not.toHaveBeenCalled();
  });
  it.each([
    { ageMs: 6 * 60 * 60 * 1000, state: "accepted", reason: null },
    { ageMs: 6 * 60 * 60 * 1000 + 1, state: "cancelled", reason: "schedule_window_expired" },
  ])(
    "keeps the six-hour dispatch boundary anchored to original createdAt at age $ageMs",
    async ({ ageMs, state, reason }) => {
      const f = fixture();
      f.row.windowKey = "Australia/Adelaide:2026-10-31";
      f.event.cadence = "daily";
      const createdAt = new Date(+f.now - ageMs).toISOString();
      f.row.createdAt = createdAt;
      await createEmailWorker(f.deps).runOnce();
      expect(f.row.createdAt).toBe(createdAt);
      expect(f.store.claim).toHaveBeenCalledWith(f.now, 1);
      expect(f.store.finish).toHaveBeenLastCalledWith(1, "fixture", state, reason, f.now);
      expect(f.transport.send).toHaveBeenCalledTimes(state === "accepted" ? 1 : 0);
      expect(f.revalidate).toHaveBeenCalledTimes(state === "accepted" ? 1 : 0);
    }
  );
  it("does not claim or send in disabled mode; preview records no SMTP call", async () => {
    const f = fixture();
    await createEmailWorker({ ...f.deps, mode: "disabled" }).runOnce();
    expect(f.store.claim).not.toHaveBeenCalled();
    await createEmailWorker({ ...f.deps, mode: "preview" }).runOnce();
    expect(f.transport.send).not.toHaveBeenCalled();
    expect(f.store.finish).toHaveBeenLastCalledWith(1, "fixture", "preview", null, f.now);
    f.store.markSending.mockResolvedValue(false);
    await createEmailWorker(f.deps).runOnce();
    expect(f.transport.send).not.toHaveBeenCalled();
  });
});
