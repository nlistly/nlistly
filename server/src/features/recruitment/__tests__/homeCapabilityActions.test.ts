import { describe, expect, it, vi } from "vitest";
import {
  capabilityHomeActions,
  type CapabilityHomeCounts,
  type SecurityRole,
} from "@nlistly/shared";
import {
  createHomeActionStore,
  type HomeActionCounters,
} from "../../../db/recruitment/homeActions.js";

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
const counts: CapabilityHomeCounts = {
  overdue: 2,
  dueSoon: 3,
  proposals: 1,
  selfAssessments: 1,
  reviews: 4,
  decisions: 5,
  interests: 47,
};

describe("Capability Home summaries", () => {
  it("includes only positive personal capability counts in both Home contexts, without a security-manager gate", async () => {
    const reader = vi.fn(async () => counts);
    const store = createHomeActionStore(counters, () => counters, reader);
    const now = new Date("2026-11-20T00:00:00Z");
    for (const context of ["visible", "mine"] as const) {
      const result = await store.compute(8, "user", now, context);
      const actions = result.actions.filter((action) => action.id.startsWith("capability-"));
      expect(actions).toHaveLength(7);
      expect(
        actions.find((action) => action.id === capabilityHomeActions.interests.id)?.count
      ).toBe(47);
      expect(actions.every((action) => action.minRole === "user")).toBe(true);
      expect(reader).toHaveBeenLastCalledWith(8, now);
    }
  });
  it("omits empty queues and never consults capability data for a missing or unknown role", async () => {
    const reader = vi.fn(async () => ({ ...counts, interests: 0, reviews: 0, decisions: 0 }));
    const store = createHomeActionStore(counters, () => counters, reader);
    expect(
      (await store.compute(8, "user")).actions.filter((action) =>
        action.id.startsWith("capability-")
      )
    ).toHaveLength(4);
    reader.mockClear();
    expect((await store.compute(8, null)).actions).toEqual([]);
    expect((await store.compute(8, "unknown" as SecurityRole)).actions).toEqual([]);
    expect(reader).not.toHaveBeenCalled();
  });
});
