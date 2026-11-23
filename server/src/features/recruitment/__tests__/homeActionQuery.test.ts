import { describe, expect, it } from "vitest";
import { parseHomeActionQuery } from "../homeActionQuery.js";

const invalid = expect.objectContaining({ status: 400, code: "invalid_home_action_context" });
describe("complete bounded Home raw query", () => {
  it("ignores unrelated keys without repairing reserved tokens", () => {
    expect(parseHomeActionQuery("/api/home-actions")).toBe("visible");
    expect(parseHomeActionQuery("/api/home-actions?x=mine&contextual=mine")).toBe("visible");
    expect(parseHomeActionQuery("/api/home-actions?%63ontext=mine&x=ignored")).toBe("mine");
    for (const query of [
      "context=unknown",
      "context=Mine",
      "context=+mine",
      "context=mine%20",
      "context=",
      "context",
      "context=null",
      "context=mine%00",
      "context=mine&context=mine",
      "context=mine&%63ontext=visible",
      "context%5B%5D=mine",
      "context%5Bx%5D=mine",
      "context=mine&context%5B0%5D=mine",
    ]) {
      expect(() => parseHomeActionQuery(`/api/home-actions?${query}`), query).toThrowError(invalid);
    }
  });
  it("measures UTF-8 bytes rather than JS code units and counts empty pairs", () => {
    const prefix = "context=mine&x=";
    const value = "é".repeat(4088) + "a";
    expect(Buffer.byteLength(prefix + value, "utf8")).toBe(8192);
    expect(parseHomeActionQuery(`/api/home-actions?${prefix}${value}`)).toBe("mine");
    expect(() => parseHomeActionQuery(`/api/home-actions?${prefix}${value}a`)).toThrowError(
      invalid
    );
    expect(parseHomeActionQuery(`/api/home-actions?${"&".repeat(999)}`)).toBe("visible");
    expect(() => parseHomeActionQuery(`/api/home-actions?${"&".repeat(1000)}`)).toThrowError(
      invalid
    );
    expect(() =>
      parseHomeActionQuery(`/api/home-actions?${Array<string>(1001).fill("x=0").join("&")}`)
    ).toThrowError(invalid);
  });
});
