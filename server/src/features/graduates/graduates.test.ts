import { expect, test } from "vitest";
import * as shared from "@nlistly/shared";

test("graduate coordinators only gain graduate management and have a dedicated destination", () => {
  expect(shared.isSecurityRole("graduate")).toBe(true);
  expect(shared.hasPermission("admin", "manage:graduates")).toBe(true);
  expect(shared.rolePermissions).toMatchObject({
    graduate: [...shared.rolePermissions.user, "manage:graduates"],
  });
  expect(shared.MENU_PAGES.find((item) => item.id === "graduates")).toMatchObject({
    to: "/graduates",
    permission: "manage:graduates",
  });
});

test("RAR input round-trips an explicit Boolean but keeps omission distinct from false", async () => {
  const { validateRarInput } = await import("../recruitment/rarInput.js");
  const req = { link: "test", roleId: 1, locationId: 1, statusId: 1, quantity: 1 };
  expect(validateRarInput({ ...req, isGraduate: true })).toMatchObject({ isGraduate: true });
  expect(validateRarInput({ ...req, isGraduate: false })).toMatchObject({ isGraduate: false });
  expect(validateRarInput(req)).not.toHaveProperty("isGraduate");
  expect(validateRarInput({ ...req, isGraduate: "true" })).toBeUndefined();
});

test("rejects the retired rotation review command", async () => {
  const { parseGraduateCommand } = await import("./input.js");
  expect(
    parseGraduateCommand({ kind: "review", rotationId: 51, rating: 4, comment: null })
  ).toBeUndefined();
});

test("planned rotation dates are real calendar days and strictly ordered", async () => {
  const { parseGraduateCommand } = await import("./input.js");
  const input = { kind: "plan", id: 1, templateId: 2, revision: 3 };
  const row = { teamId: 1, orgUnitId: 2, leadId: 3, startsOn: "2028-02-29", endsOn: "2028-08-29" };
  expect(parseGraduateCommand({ ...input, rotations: [row] })).toBeDefined();
  expect(
    parseGraduateCommand({ ...input, rotations: [{ ...row, startsOn: "2027-02-29" }] })
  ).toBeUndefined();
  expect(
    parseGraduateCommand({ ...input, rotations: [{ ...row, endsOn: row.startsOn }] })
  ).toBeUndefined();
});

test("withdrawal requires a reason and does not accept a caller-supplied actor or date", async () => {
  const { parseGraduateCommand } = await import("./input.js");
  const command = { kind: "withdraw", id: 2, reason: "  Duplicate enrolment  " };
  expect(parseGraduateCommand(command)).toEqual({ ...command, reason: "Duplicate enrolment" });
  for (const reason of [undefined, " ", "x".repeat(1001), "invalid\0reason"])
    expect(parseGraduateCommand({ ...command, reason })).toBeUndefined();
  expect(parseGraduateCommand({ ...command, actorId: 2 })).toBeUndefined();
  expect(parseGraduateCommand({ ...command, withdrawnAt: "2027-01-01" })).toBeUndefined();
});

test("requires first placement but accepts later unassigned and explicit outside rotations", async () => {
  const { parseGraduateCommand } = await import("./input.js");
  const input = { kind: "plan", id: 1, templateId: 2, revision: 1 };
  const first = {
    teamId: 1,
    orgUnitId: 2,
    leadId: 3,
    startsOn: "2028-01-01",
    endsOn: "2028-03-01",
  };
  const later = {
    teamId: null,
    orgUnitId: null,
    leadId: null,
    startsOn: "2028-03-01",
    endsOn: "2028-06-01",
  };
  expect(parseGraduateCommand({ ...input, rotations: [first, later] })).toMatchObject({
    rotations: [first, later],
  });
  expect(parseGraduateCommand({ ...input, rotations: [later] })).toBeUndefined();
  const outside = { ...later, outsideDepartment: true, leadId: 5 };
  expect(parseGraduateCommand({ ...input, rotations: [first, outside] })).toMatchObject({
    rotations: [first, outside],
  });
  expect(
    parseGraduateCommand({ ...input, rotations: [first, { ...outside, teamId: 1 }] })
  ).toBeUndefined();
  expect(
    parseGraduateCommand({ ...input, rotations: [first, { ...later, leadId: 5 }] })
  ).toBeUndefined();
});

test("graduate Home queues admit managers and graduate operators, not unrelated roles", async () => {
  const { canRoleSeeAction } = await import("../../db/recruitment/homeActions.js");
  for (const role of [
    null,
    "user",
    "recruiter",
    "manager",
    "induction",
    "graduate",
    "admin",
  ] as const) {
    for (const id of [
      "graduate-enrolment",
      "graduate-rotation-placement",
      "graduate-upcoming-rotations",
    ])
      expect(canRoleSeeAction(role, id), `${role}: ${id}`).toBe(
        role === "graduate" || role === "admin" || role === "manager"
      );
  }
});

test("template input requires a department and validates the exact observed active template", async () => {
  const { parseGraduateCommand } = await import("./input.js");
  const template = {
    orgUnitId: 2,
    name: "Engineering",
    enabled: true,
    steps: [{ title: "First", months: 6 }],
  };
  const command = { kind: "template", template, expectedActive: { id: 7, revision: 3 } };
  expect(parseGraduateCommand(command)).toEqual(command);
  expect(parseGraduateCommand({ ...command, expectedActive: null })).toBeDefined();
  expect(parseGraduateCommand({ ...command, expectedActive: { id: 7 } })).toBeUndefined();
  expect(
    parseGraduateCommand({ ...command, template: { ...template, orgUnitId: null } })
  ).toBeUndefined();
});
