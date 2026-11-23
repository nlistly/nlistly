import { describe, expect, it, vi } from "vitest";
import { createAdminStore } from "../../settings/admin.js";
import { createDataTransferStore } from "../../transfer/dataTransfer.js";
import { createApplicantStore } from "../../recruitment/applicants.js";
import { createApplicantProfileStore } from "../../recruitment/applicantProfiles.js";
import { createEmployeeStore } from "../../people/employees.js";
import { createInterviewStore } from "../../recruitment/interviews.js";
import { createReviewStore } from "../../recruitment/review.js";
import { createApplicantNoteStore } from "../../recruitment/applicantNotes.js";
const authority = vi.hoisted(() => ({
  load: vi.fn(async () => {
    throw Object.assign(new Error("scope revoked"), { status: 403 });
  }),
}));
vi.mock("../../organisation/organisation.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../organisation/organisation.js")>()),
  loadOrganisationScope: authority.load,
}));
const { database } = vi.hoisted(() => {
  const db = {
    transaction: async (callback: (tx: unknown) => unknown) => callback({}),
    select: () => {
      throw new Error("Business read before scope lock");
    },
  };
  return { database: db };
});
vi.mock("../../index.js", () => ({ db: database }));
describe("fresh transaction authority for operational mutation families", () => {
  it.each([
    [
      "team create",
      () => createAdminStore().createTeam({ name: "Team", orgUnitId: 30 }, "revoked"),
    ],
    [
      "team update",
      () => createAdminStore().updateTeam(1, { name: "Team", orgUnitId: 30 }, "revoked"),
    ],
    ["question create", () => createAdminStore().createQuestion({} as never, "revoked")],
    ["question update", () => createAdminStore().updateQuestion(1, {} as never, "revoked")],
    ["question active", () => createAdminStore().setQuestionActive(1, true, "revoked")],
    ["question delete", () => createAdminStore().removeQuestion(1, "revoked")],
    ["question order", () => createAdminStore().reorderQuestions([1], "revoked")],
    [
      "Workday import",
      () => createDataTransferStore().importWorkday("Requisition ID\nREQ1", "revoked"),
    ],
    [
      "application create",
      () => createApplicantStore().create(1, { firstName: "A", lastName: "B" } as never, "revoked"),
    ],
    ["application update", () => createApplicantStore().update(1, {} as never, "revoked")],
    ["application delete", () => createApplicantStore().remove(1, "revoked")],
    ["workflow", () => createApplicantStore().changeWorkflowState(1, 2, "revoked")],
    ["bulk workflow", () => createApplicantStore().changeWorkflowStateBulk(1, [1], 2, "revoked")],
    [
      "profile create",
      () => createApplicantProfileStore().create({ firstName: "A", lastName: "B" }, "revoked"),
    ],
    [
      "profile update",
      () => createApplicantProfileStore().update(1, { firstName: "A", lastName: "B" }, "revoked"),
    ],
    [
      "profile conversion",
      () => createApplicantProfileStore().createOrLinkEmployee(1, { employeeId: 1 }, "revoked"),
    ],
    ["employee theme", () => createEmployeeStore().setTheme(1, "corporate", "dark", "revoked")],
    [
      "employee update",
      () => createEmployeeStore().update(1, { roleId: null } as never, "revoked"),
    ],
    [
      "interview create",
      () => createInterviewStore().create(1, "technical", {} as never, "revoked"),
    ],
    [
      "interview update",
      () => createInterviewStore().update(1, "technical", {} as never, "revoked"),
    ],
    ["interview cancel", () => createInterviewStore().cancel(1, "technical", "revoked")],
    [
      "review decision",
      () => createReviewStore().recordDecision(1, "technical", {} as never, "revoked"),
    ],
    ["note create", () => createApplicantNoteStore().create(1, "note", "revoked")],
    ["note update", () => createApplicantNoteStore().update(1, "note", "revoked")],
    ["note delete", () => createApplicantNoteStore().remove(1, "revoked")],
  ] as const)("locks fresh scope before business reads for %s", async (_name, mutate) => {
    authority.load.mockClear();
    await expect(mutate()).rejects.toMatchObject({ status: 403 });
    expect(authority.load).toHaveBeenCalledWith(expect.anything(), "revoked", { lock: true });
  });
});
