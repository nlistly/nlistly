import { describe, expect, it, vi } from "vitest";
import {
  createHomeActionStore,
  type HomeActionCounters,
} from "../../../db/recruitment/homeActions.js";
import { createAdminHomeReader } from "../../../db/settings/adminHomeActions.js";
import type { SecurityRole } from "@nlistly/shared";

vi.mock("../../../db/index.js", () => ({ db: undefined }));
vi.mock("../../../db/settings/adminHomeActions.js", () => ({
  createAdminHomeReader: vi.fn(() => vi.fn()),
}));
const zero = async () => 0;
const counters: HomeActionCounters = {
  screenCvs: zero,
  upcoming: zero,
  publishNotes: zero,
  scheduleInterviews: zero,
  reviewResults: zero,
  finalAssessments: zero,
  offerApplicants: zero,
  offerUpdates: zero,
};

describe("Administrator Home summaries", () => {
  it("wires the production reader by default without adding database reads to injected-counter fixtures", () => {
    vi.mocked(createAdminHomeReader).mockClear();
    createHomeActionStore();
    expect(createAdminHomeReader).toHaveBeenCalledTimes(1);
    vi.mocked(createAdminHomeReader).mockClear();
    createHomeActionStore(counters);
    expect(createAdminHomeReader).not.toHaveBeenCalled();
  });

  it.each(["user", "recruiter", "manager", null, "unknown"])(
    "does not consult or disclose admin queues for %s",
    async (role) => {
      const reader = vi.fn(async () => ({ feedback: 2, skillRequests: 3 }));
      const store = createHomeActionStore(counters, () => counters, undefined, reader);
      expect(
        (await store.compute(8, role as SecurityRole | null)).actions.some((a) =>
          a.id.startsWith("admin-")
        )
      ).toBe(false);
      expect(reader).not.toHaveBeenCalled();
    }
  );

  it("omits empty queues and fails closed when the current administrator check no longer passes", async () => {
    const reader = vi
      .fn()
      .mockResolvedValueOnce({ feedback: 0, skillRequests: 3 })
      .mockResolvedValueOnce(null);
    const store = createHomeActionStore(counters, () => counters, undefined, reader);
    expect(
      (await store.compute(8, "admin")).actions
        .filter((a) => a.id.startsWith("admin-"))
        .map((a) => a.id)
    ).toEqual(["admin-skill-requests"]);
    expect((await store.compute(8, "admin")).actions.some((a) => a.id.startsWith("admin-"))).toBe(
      false
    );
  });

  it.each(["visible", "mine"] as const)(
    "includes count-only administrator queues in %s context",
    async (context) => {
      const reader = vi.fn(async () => ({ feedback: 2, skillRequests: 3 }));
      const store = createHomeActionStore(counters, () => counters, undefined, reader);
      const result = await store.compute(8, "admin", undefined, context);
      expect(result.actions.filter((action) => action.id.startsWith("admin-"))).toEqual([
        {
          id: "admin-feedback",
          label: "Submitted feedback",
          icon: "mdi-message-text-outline",
          count: 2,
          minRole: "admin",
        },
        {
          id: "admin-skill-requests",
          label: "Skills catalogue requests",
          icon: "mdi-book-plus-outline",
          count: 3,
          minRole: "admin",
        },
      ]);
      expect(reader).toHaveBeenCalledWith(8);
    }
  );
});
