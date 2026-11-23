import { describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import type { EmailDatabase } from "../../notifications/store.js";
import { createPushApplication } from "../application.js";

const unusedDatabase: EmailDatabase = {
  query: async () => {
    throw new Error("Disabled push must not access SQL");
  },
  transaction: async () => {
    throw new Error("Disabled push must not access SQL");
  },
};
describe("independent push process lifecycle", () => {
  it("never scans, sends or creates session bindings while disabled", async () => {
    const send = vi.fn(async () => {});
    const binding = vi.fn(async () => ({ hash: "a".repeat(64), expiresAt: new Date() }));
    const push = createPushApplication({
      config: { enabled: false },
      database: unusedDatabase,
      transport: { send },
      domain: { readTasks: async () => [], revalidate: async () => null },
      sessions: { binding, isActive: async () => false, forget: () => randomUUID() },
    });
    push.start();
    await push.stop();
    expect(send).not.toHaveBeenCalled();
    expect(binding).not.toHaveBeenCalled();
  });
});
