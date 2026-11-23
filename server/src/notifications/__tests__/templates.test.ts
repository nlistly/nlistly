import { describe, it, expect } from "vitest";
import { renderEmail, sanitiseHtml, validateLogo } from "../templates.js";
import { defaultTemplate, defaultEvent } from "../settings.js";
describe("safe notification content", () => {
  it("bounds large rollups while preserving a current-work link and the total count", () => {
    const result = renderEmail(defaultEvent("screen_cvs"), defaultTemplate(), {
      recipientName: "Sam",
      eventName: "Screen CVs",
      appUrl: "https://nlistly.example",
      items: Array.from({ length: 125 }, (_, i) => ({
        title: `Item ${i + 1}`,
        path: `/applications/${i + 1}`,
      })),
    });
    expect(result.subject).toContain("125");
    expect(result.html).toContain("25 more");
    expect(result.html).not.toContain("Item 101");
    expect(result.text).toContain("25 more");
  });
  it("renders only supported escaped variables, canonical links and a branded plain/HTML pair", () => {
    const event = {
      ...defaultEvent("screen_cvs"),
      subject: "{{eventName}} for {{recipientName}}",
      bodyHtml:
        '<p>Hello {{recipientName}}</p>{{items}}<script>alert(1)</script><a href="javascript:alert(1)">bad</a>',
    };
    const mail = renderEmail(event, defaultTemplate(), {
      recipientName: "<img src=x onerror=bad>",
      eventName: "CVs",
      items: [{ title: "<b>A&B</b>", path: "/applications?x=1&y=2" }],
      appUrl: "https://nlistly.example",
    });
    expect(mail.html).not.toContain("<script");
    expect(mail.html).not.toContain("javascript:");
    expect(mail.html).toContain("&lt;img");
    expect(mail.html).toContain("&lt;b&gt;A&amp;B&lt;/b&gt;");
    expect(mail.html).toContain("https://nlistly.example/applications?x=1&amp;y=2");
    expect(mail.text).toContain("A&B");
    expect(mail.text).toContain("https://nlistly.example/applications");
    expect(mail.html).toContain("Nlistly");
    expect(() =>
      renderEmail({ ...event, subject: "Hi\r\nBcc: evil@example.test" }, defaultTemplate(), {
        recipientName: "Sam",
        eventName: "Work",
        items: [],
        appUrl: "https://nlistly.example",
      })
    ).toThrow(/header/i);
    expect(() => sanitiseHtml("<p>{{secret}}</p>")).toThrow(/variable/i);
    expect(
      sanitiseHtml(
        '<p style="color:red;position:fixed;background:url(https://evil.test)">safe</p><iframe src="https://evil.test"></iframe>'
      )
    ).not.toMatch(/position|url\(|iframe/);
    expect(() =>
      validateLogo({
        mime: "image/png",
        base64: Buffer.from('<svg onload="bad"/>').toString("base64"),
        alt: "x",
      })
    ).toThrow(/logo/i);
  });
});
