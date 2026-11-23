import { describe, expect, it, vi } from "vitest";
import { createInterviewStore } from "../../recruitment/interviews.js";
const authority = vi.hoisted(() => ({
  load: vi.fn(async () => {
    throw Object.assign(new Error("scope revoked"), { status: 403 });
  }),
}));
vi.mock("../../organisation/organisation.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../organisation/organisation.js")>()),
  loadOrganisationScope: authority.load,
}));
vi.mock("../../index.js", () => ({
  db: { transaction: async (callback: (tx: unknown) => unknown) => callback({}) },
}));
describe("personal interview evidence still requires fresh identity", () => {
  it.each([
    () =>
      createInterviewStore().upsertQuestionAnswer(
        1,
        2,
        { notes: "", rating: 4, skipped: false },
        "revoked"
      ),
    () => createInterviewStore().updateFinalSummary(1, 7, "draft", "revoked"),
    () => createInterviewStore().publishNotes(1, 7, "final", "revoked"),
  ])("rechecks active actor authority before evidence/resource locks", async (write) => {
    await expect(write()).rejects.toMatchObject({ status: 403 });
  });
});
