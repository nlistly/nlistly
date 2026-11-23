import { describe, expect, it } from "vitest";
import {
  homeActionTargetUrl,
  parseHomeActionContext,
} from "../../../db/recruitment/homeActions.js";

describe("parseHomeActionContext", () => {
  it("accepts only absent or exact scalar visible/mine and rejects ambiguous queries with typed 400", () => {
    expect(parseHomeActionContext).toBeTypeOf("function");
    expect(parseHomeActionContext(undefined)).toBe("visible");
    expect(parseHomeActionContext("visible")).toBe("visible");
    expect(parseHomeActionContext("mine")).toBe("mine");
    for (const input of [
      null,
      "",
      "Mine",
      " mine",
      "mine ",
      "all",
      "mine,visible",
      1,
      true,
      ["mine"],
      ["mine", "visible"],
      ["mine", "mine"],
      { context: "mine" },
      { 0: "mine" },
    ]) {
      expect(() => parseHomeActionContext(input), JSON.stringify(input)).toThrowError(
        expect.objectContaining({
          status: 400,
          code: "invalid_home_action_context",
        })
      );
    }
  });
});

describe("homeActionTargetUrl", () => {
  it("leaves default destinations byte-for-byte intact but carries mine through existing query and fragment", () => {
    expect(homeActionTargetUrl).toBeTypeOf("function");
    for (const path of [
      "/rar/10",
      "/final-assessments/10",
      "/interview-review/technical/102",
      "/interviews/20",
      "/rar/10?applicantId=104#candidate",
    ]) {
      expect(homeActionTargetUrl(path)).toBe(path);
      expect(homeActionTargetUrl(path, "visible")).toBe(path);
      const target = new URL(homeActionTargetUrl(path, "mine"), "https://synthetic.invalid");
      const original = new URL(path, "https://synthetic.invalid");
      expect(target.pathname).toBe(original.pathname);
      expect(target.hash).toBe(original.hash);
      expect(target.searchParams.getAll("context")).toEqual(["mine"]);
      if (original.searchParams.has("applicantId"))
        expect(target.searchParams.get("applicantId")).toBe("104");
    }
    expect(homeActionTargetUrl("/rar/10?applicantId=104&context=visible#candidate", "mine")).toBe(
      "/rar/10?applicantId=104&context=mine#candidate"
    );
  });
});
