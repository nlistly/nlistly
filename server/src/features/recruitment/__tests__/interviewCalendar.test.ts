import { describe, expect, it } from "vitest";
import { interviewCalendarText, workEmailError, type InterviewCalendar } from "@nlistly/shared";
import { validateEmployeeInput } from "../../people/employeeInput.js";

const booking: InterviewCalendar = {
  id: 12,
  scheduledAt: "2026-12-01T22:30:00.000Z",
  durationMinutes: 90,
  revision: 2,
  applicantName: "Alex Morgan",
  roleName: "Software Engineer",
  interviewType: "technical",
  locationName: "Adelaide office",
  roomName: "Meeting room 3",
  req: "00123",
  rarId: 8,
  panel: [
    { employeeId: 4, name: "Priya Shah", email: "priya.shah@example.test" },
    { employeeId: 5, name: "Jordan Lee", email: "jordan@example.test" },
  ],
};
const stamp = new Date("2026-11-11T00:00:00Z");
const unfold = (text: string) => text.replace(/\r\n /g, "");

describe("Outlook calendar export", () => {
  it("exports the saved instant and duration with subject, booked room, required panel and app link", () => {
    const text = unfold(interviewCalendarText(booking, "https://nlistly.example.test", stamp));
    expect(text).toContain("DTSTART:20261201T223000Z\r\nDTEND:20261202T000000Z");
    expect(text).toContain("SUMMARY:Interview - Alex Morgan - Software Engineer - Adelaide office");
    expect(text).toContain("LOCATION:Meeting room 3 - Adelaide office");
    expect(text).toContain("ROLE=REQ-PARTICIPANT");
    expect(text).toContain("mailto:priya.shah@example.test");
    expect(text).toContain("mailto:jordan@example.test");
    expect(text).toContain("URL:https://nlistly.example.test/interviews/12");
    expect(text).toContain("SEQUENCE:2");
    expect(text).toContain("METHOD:PUBLISH");
    expect(text).not.toContain("ORGANIZER:");
  });
  it("keeps an event's identity when its booking changes and folds Unicode at 75 UTF-8 octets", () => {
    const text = interviewCalendarText(
      { ...booking, applicantName: "😀é".repeat(70) },
      "https://nlistly.example.test",
      stamp
    );
    for (const line of text.split("\r\n")) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
    expect(unfold(text)).toContain("😀é".repeat(70));
    const uid = (ics: string) =>
      unfold(ics)
        .split("\r\n")
        .find((line) => line.startsWith("UID:"));
    expect(uid(text)).toBe(
      uid(
        interviewCalendarText(
          { ...booking, scheduledAt: "2027-01-01T12:00:00Z", revision: 3 },
          "https://nlistly.example.test",
          stamp
        )
      )
    );
  });
  it("escapes user-controlled text rather than allowing extra calendar properties", () => {
    const text = unfold(
      interviewCalendarText(
        {
          ...booking,
          roomName: "A, B; C\\D\r\nATTACH:https://evil.test/x",
          panel: [{ employeeId: 1, name: 'Lee; "Chair"\nADMIN', email: "lee@example.test" }],
        },
        "https://nlistly.example.test",
        stamp
      )
    );
    expect(text).toContain("A\\, B\\; C\\\\D\\nATTACH:");
    expect(text).not.toContain("\r\nATTACH:");
    expect(text).toContain("CN=\"Lee; ^'Chair^'^nADMIN\"");
  });
  it.each([
    ["staff?cc=other", "staff%3Fcc%3Dother"],
    ["staff#tag", "staff%23tag"],
    ["staff%2Falias", "staff%252Falias"],
    ["staff/ops+tag&team", "staff%2Fops%2Btag%26team"],
    ["staff!$'*alias", "staff%21%24%27%2Aalias"],
  ])(
    "percent-encodes reserved local-part characters in %s without adding mailto headers or fragments",
    (local, encoded) => {
      const email = `${local}@example.test`;
      expect(workEmailError(email)).toBeNull();
      const text = unfold(
        interviewCalendarText(
          { ...booking, panel: [{ employeeId: 4, name: "Priya Shah", email: ` ${email} ` }] },
          "https://nlistly.example.test",
          stamp
        )
      );
      const attendee = text.split("\r\n").find((line) => line.startsWith("ATTENDEE;"))!;
      const address = attendee.slice(attendee.indexOf(":mailto:") + 1);
      expect(address).toBe(`mailto:${encoded}@example.test`);
      const uri = new URL(address);
      expect(uri.search).toBe("");
      expect(uri.hash).toBe("");
      expect(decodeURIComponent(uri.pathname)).toBe(email);
    }
  );
  it.each(["priya.shah@example.test", " PRIYA.SHAH@EXAMPLE.TEST "])(
    "refuses an ambiguous required panel sharing mailbox %j and names every conflict",
    (email) => {
      const panel = [booking.panel[0]!, { ...booking.panel[1]!, email }];
      expect(() =>
        interviewCalendarText({ ...booking, panel }, "https://nlistly.example.test", stamp)
      ).toThrow(/duplicate.*Priya Shah.*Jordan Lee.*No calendar was downloaded/i);
    }
  );
  it("never silently drops a panellist or fabricates a missing address", () => {
    expect(() =>
      interviewCalendarText(
        { ...booking, panel: [{ employeeId: 5, name: "Jordan Lee", email: null }] },
        "https://nlistly.example.test",
        stamp
      )
    ).toThrow(/Jordan Lee/);
    expect(() =>
      interviewCalendarText({ ...booking, panel: [] }, "https://nlistly.example.test", stamp)
    ).toThrow(/panel/i);
  });
});

describe("explicit employee work email", () => {
  const employee = {
    firstName: "Ada",
    lastName: "Staff",
    namecode: "ada",
    teamId: null,
    roleId: null,
    locationId: null,
  };
  it("accepts a trimmed address, explicit clear and omission without changing other fields", () => {
    expect(validateEmployeeInput({ ...employee, email: " ada@example.test " })).toHaveProperty(
      "email",
      "ada@example.test"
    );
    expect(validateEmployeeInput({ ...employee, email: null })).toHaveProperty("email", null);
    expect(validateEmployeeInput(employee)).not.toHaveProperty("email");
  });
  it.each([
    "bad",
    "a@example.test\r\nATTENDEE:mailto:other@example.test",
    "A <a@example.test>",
    "a@b?x",
    "a@@example.test",
    42,
  ])("refuses unsafe work email %j", (email) => {
    expect(workEmailError(email)).toBeTruthy();
    expect(validateEmployeeInput({ ...employee, email })).toBeUndefined();
  });
});
