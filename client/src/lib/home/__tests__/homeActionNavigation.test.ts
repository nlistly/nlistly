import { describe, expect, it } from "vitest";
import { parseQuery } from "vue-router";
import {
  carryHomeActionContext,
  homeActionBackLabel,
  homeActionBackLink,
  homeActionTargetUrl,
  readHomeActionContext,
} from "../homeActionNavigation";

describe("Home navigation context policy", () => {
  it("preserves default visible targets byte-for-byte and mine query/fragment without duplicate context", () => {
    const path = "/rar/9?applicantId=42&keep=a%20b#existing";
    expect(homeActionTargetUrl(path)).toBe(path);
    expect(homeActionTargetUrl(path, "visible", "screen-cvs")).toBe(path);
    const own = new URL(
      homeActionTargetUrl(
        `${path.replace("#existing", "")}&context=visible&context=mine#existing`,
        "mine",
        "screen-cvs"
      ),
      "https://nlistly.invalid"
    );
    expect(own.searchParams.getAll("context")).toEqual(["mine"]);
    expect(own.searchParams.get("applicantId")).toBe("42");
    expect(own.searchParams.get("keep")).toBe("a b");
    expect(own.hash).toBe("#existing");
  });
  it("retains personal origin through child navigation but never copies one-shot drawer state", () => {
    const route = {
      query: parseQuery("context=mine&applicantId=42&unrelated=yes"),
      hash: "#schedule-interviews",
    };
    expect(carryHomeActionContext("/interviews/20?keep=yes", route)).toBe(
      "/interviews/20?keep=yes&context=mine#schedule-interviews"
    );
    expect(homeActionBackLink("/interviews", route)).toBe("/?context=mine#schedule-interviews");
    expect(homeActionBackLabel("Interviews", route)).toBe("Assigned to me");
    expect(homeActionBackLink("/interviews", { query: {}, hash: "#ignored" })).toBe("/interviews");
    expect(homeActionBackLabel("Interviews", { query: {}, hash: "" })).toBe("Interviews");
  });
  it.each([
    "context",
    "context=",
    "context=Mine",
    "context=%20mine",
    "context=mine&context=mine",
    "context=mine&context=visible",
    "context[x]=mine",
    "context[]=mine",
    "context=mine&context[]=visible",
  ])("retains invalid %s on back links instead of broadening or silently repairing", (query) => {
    const route = { query: parseQuery(query), hash: "#screen-cvs" };
    expect(() => readHomeActionContext(route.query)).toThrow("context must be visible or mine");
    const result = new URL(homeActionBackLink("/recruitment", route), "https://nlistly.invalid");
    expect(result.pathname).toBe("/");
    expect(result.hash).toBe(route.hash);
    expect(() => readHomeActionContext(parseQuery(result.search))).toThrow(
      "context must be visible or mine"
    );
    expect(homeActionBackLabel("Recruitment", route)).toBe("Home actions");
  });
});
