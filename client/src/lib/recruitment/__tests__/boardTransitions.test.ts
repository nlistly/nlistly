import { describe, expect, it } from "vitest";
import {
  canDragBetween,
  NEW_STATE,
  REJECTED_SCREENED_STATE,
  SCREENED_STATE,
  TECHNICAL_INTERVIEW_STATE,
} from "@nlistly/shared";

describe("canDragBetween", () => {
  it("allows the six transitions the board carries", () => {
    expect(canDragBetween(NEW_STATE, SCREENED_STATE)).toBe(true);
    expect(canDragBetween(NEW_STATE, REJECTED_SCREENED_STATE)).toBe(true);
    expect(canDragBetween(NEW_STATE, TECHNICAL_INTERVIEW_STATE)).toBe(true);
    expect(canDragBetween(SCREENED_STATE, NEW_STATE)).toBe(true);
    expect(canDragBetween(SCREENED_STATE, REJECTED_SCREENED_STATE)).toBe(true);
    expect(canDragBetween(SCREENED_STATE, TECHNICAL_INTERVIEW_STATE)).toBe(true);
  });

  it("lets a screening rejection return to the pipeline's first moves", () => {
    expect(canDragBetween(REJECTED_SCREENED_STATE, NEW_STATE)).toBe(true);
    expect(canDragBetween(REJECTED_SCREENED_STATE, SCREENED_STATE)).toBe(true);
    expect(canDragBetween(REJECTED_SCREENED_STATE, TECHNICAL_INTERVIEW_STATE)).toBe(false);
  });

  it("refuses every transition that has a page of its own", () => {
    for (const target of [
      "Soft-skills interview",
      "Final assessment",
      "Offer",
      "Hired",
      "Rejected - Technical interview",
      "Rejected - Soft-skills interview",
      "Rejected - Final assessment",
      "Rejected - Offer",
    ]) {
      expect(canDragBetween(NEW_STATE, target)).toBe(false);
      expect(canDragBetween(SCREENED_STATE, target)).toBe(false);
      expect(canDragBetween(TECHNICAL_INTERVIEW_STATE, target)).toBe(false);
    }
  });

  it("gives a state with no entry nowhere to go", () => {
    for (const target of [NEW_STATE, SCREENED_STATE, TECHNICAL_INTERVIEW_STATE]) {
      expect(canDragBetween("Offer", target)).toBe(false);
    }
    expect(canDragBetween(undefined, SCREENED_STATE)).toBe(false);
    expect(canDragBetween(NEW_STATE, null)).toBe(false);
  });
});
