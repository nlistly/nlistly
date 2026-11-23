import { describe, expect, it } from "vitest";
import { requisitionTemplateError, requisitionUrl } from "@nlistly/shared";

describe("configured requisition links", () => {
  it("injects literal RAR and REQ identifiers into their configured path or query", () => {
    expect(requisitionUrl("https://example.domain.com/some/page/{#RAR}", "rar", "00123")).toBe(
      "https://example.domain.com/some/page/00123"
    );
    expect(
      requisitionUrl(
        "https://someotherdomain.com/page/other/req={#REQ}",
        "req",
        "REQ /42?admin=true#x"
      )
    ).toBe("https://someotherdomain.com/page/other/req=REQ%20%2F42%3Fadmin%3Dtrue%23x");
    expect(requisitionUrl("https://example.test/{#REQ}?again={#REQ}", "req", "0009")).toBe(
      "https://example.test/0009?again=0009"
    );
  });
  it("keeps empty/unconfigured identifiers as plain text rather than linking somewhere misleading", () => {
    for (const value of [null, undefined, "", "   "])
      expect(requisitionUrl("https://example.test/{#RAR}", "rar", value)).toBeNull();
    expect(requisitionUrl(null, "rar", "42")).toBeNull();
    expect(requisitionUrl("", "req", "42")).toBeNull();
    expect(requisitionTemplateError(null, "rar")).toBeNull();
    expect(requisitionTemplateError("", "req")).toBeNull();
  });
  it.each([".", ".."])(
    "fails closed when identifier %s changes path structure but permits literal query values",
    (identifier) => {
      for (const path of ["/items/{#RAR}", "/items/{#RAR}/detail", "/items/{#RAR}/.."]) {
        expect(requisitionUrl(`https://example.test${path}`, "rar", identifier)).toBeNull();
      }
      expect(requisitionUrl("https://example.test/items?req={#REQ}", "req", identifier)).toBe(
        `https://example.test/items?req=${identifier}`
      );
      expect(requisitionUrl("https://example.test/id-{#RAR}", "rar", identifier)).toBe(
        `https://example.test/id-${identifier}`
      );
      if (identifier === ".")
        expect(
          requisitionUrl("https://example.test/items/%2e{#RAR}", "rar", identifier)
        ).toBeNull();
      expect(
        requisitionUrl("https://example.test/__nlistly_identifier__?req={#REQ}", "req", identifier)
      ).toBe(`https://example.test/__nlistly_identifier__?req=${identifier}`);
    }
  );
  it.each([
    "javascript:alert('{#RAR}')",
    "data:text/html,{#RAR}",
    "//example.test/{#RAR}",
    "https://user:password@example.test/{#RAR}",
    "https://{#RAR}.example.test/path",
    "https://example.test/path",
    "https://example.test/{#REQ}",
    "https://example.test/{#RAR}/{other}",
    "https://example.test/{#RAR}\r\nContent-Type: text/html",
    `https://example.test/${"x".repeat(2048)}/{#RAR}`,
  ])("rejects unsafe, malformed or ambiguous template %s", (template) => {
    expect(requisitionTemplateError(template, "rar")).toBeTruthy();
    expect(requisitionUrl(template, "rar", "42")).toBeNull();
  });
  it("allows an explicitly configured HTTP intranet and fragments without normalizing the saved format", () => {
    expect(requisitionTemplateError("http://intranet.example:8080/rars/{#RAR}", "rar")).toBeNull();
    expect(requisitionUrl("https://Example.test/view#rar={#RAR}", "rar", "RAR-09")).toBe(
      "https://Example.test/view#rar=RAR-09"
    );
  });
});
