import { describe, expect, it } from "vitest";
import {
  selectAnalyticsObservation,
  type AnalyticsHistoricalObservationCandidate,
  type AnalyticsObservationCandidate,
  type FrameworkSnapshot,
} from "@nlistly/shared";
const snapshot: FrameworkSnapshot = {
  competencyId: 1,
  competencyName: "Q",
  disciplineId: 1,
  disciplineName: "D",
  scaleVersionId: 1,
  levels: [1, 2].map((rank) => ({ rank, label: String(rank - 1) })),
  criteria: [
    {
      criterionId: 1,
      criterionRevision: 1,
      name: "Thinking",
      description: "",
      targetRank: 2,
      anchors: [1, 2].map((rank) => ({ rank, text: String(rank) })),
    },
  ],
};
const legacy: AnalyticsHistoricalObservationCandidate = {
  source: "historical",
  historicalAssessmentId: 10,
  employeeId: 1,
  assessmentDate: "2024-05-31",
  phase: "reviewer",
  confirmed: true,
  revoked: false,
  snapshot,
  answers: [{ criterionId: 1, rank: 1 }],
};
const modern: AnalyticsObservationCandidate = {
  employeeId: 1,
  reviewId: 20,
  assessmentId: 20,
  reviewState: "approved",
  phase: "reviewer",
  authorEmployeeId: 2,
  reviewerEmployeeId: 2,
  submittedAt: "2023-01-01T00:00:00Z",
  approvedAt: "2023-02-01T00:00:00Z",
  supersededAt: null,
  award: { id: 20, employeeId: 1, competencyId: 1, reviewId: 20, revokedAt: null },
  snapshot,
  answers: [{ criterionId: 1, rank: 2 }],
};
describe("historical analytics provenance", () => {
  it("selects confirmed historical assessor evidence without fabricating a review or requiring a new award", () => {
    expect(
      selectAnalyticsObservation(snapshot, snapshot.criteria[0]!, [modern, legacy])
    ).toMatchObject({
      state: "validated",
      rank: 1,
      source: "historical",
      reviewId: null,
      historicalAssessmentId: 10,
      evidenceAt: "2024-05-31",
    });
  });
  it("retains modern validation semantics and does not promote historical self or unconfirmed sources", () => {
    expect(
      selectAnalyticsObservation(snapshot, snapshot.criteria[0]!, [{ ...legacy, phase: "self" }])
    ).toEqual({ state: "self_submitted" });
    expect(
      selectAnalyticsObservation(snapshot, snapshot.criteria[0]!, [{ ...legacy, confirmed: false }])
    ).toEqual({ state: "not_assessed" });
    expect(
      selectAnalyticsObservation(snapshot, snapshot.criteria[0]!, [
        legacy,
        { ...modern, approvedAt: "2025-01-01T00:00:00Z" },
      ])
    ).toMatchObject({ source: "review", reviewId: 20, rank: 2 });
  });
  it("selects a revoked latest source before rejecting it, never falling back", () => {
    expect(
      selectAnalyticsObservation(snapshot, snapshot.criteria[0]!, [
        modern,
        { ...legacy, revoked: true },
      ])
    ).toEqual({ state: "revoked_source" });
    expect(
      selectAnalyticsObservation(snapshot, snapshot.criteria[0]!, [
        { ...legacy, snapshot: { ...snapshot, scaleVersionId: 2 } },
      ])
    ).toEqual({ state: "incompatible" });
  });
});
