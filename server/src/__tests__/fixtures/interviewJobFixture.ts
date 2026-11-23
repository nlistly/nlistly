import { memoryDatabase } from "./recruitmentTestDatabase.js";
import { withOperationalScope } from "../../db/scope/operationalScope.js";

export function interviewJobFixture() {
  const fixture = memoryDatabase({
    employees: [
      ...["user", "recruiter", "manager", "admin"].map((securityRole, index) => ({
        id: index + 1,
        namecode: `panel-${securityRole}`,
        securityRole,
        disabled: false,
        firstName: "Synthetic",
        lastName: securityRole,
        orgUnitId: 99,
      })),
      ...["user", "recruiter", "manager", "admin"].map((securityRole, index) => ({
        id: index + 11,
        namecode: `other-${securityRole}`,
        securityRole,
        disabled: false,
        firstName: "Other",
        lastName: securityRole,
        orgUnitId: 10,
      })),
    ],
    org_units: [
      { id: 10, name: "Engineering", parentId: null },
      { id: 99, name: "Unrelated department", parentId: null },
    ],
    interviews: [
      { id: 12, rarApplicantId: 8 },
      { id: 13, rarApplicantId: 9 },
    ],
    rar_applicants: [
      { id: 8, rarId: 20, applicantProfileId: 1 },
      { id: 9, rarId: 21, applicantProfileId: 2 },
    ],
    applicants: [
      { id: 1, employeeId: null, firstName: "PRIVATE_CANDIDATE" },
      { id: 2, employeeId: null },
    ],
    rars: [
      {
        id: 20,
        orgUnitId: 10,
        roleId: 7,
        locationId: 3,
        req: "req-123",
        quantity: 2,
        statusId: 5,
        why: "PRIVATE_WHY",
        notes: "PRIVATE_NOTES",
        link: "https://private.example.test",
        hiringManagerEmployeeId: 11,
        createdByEmployeeId: 12,
        createdAt: "PRIVATE_CREATED",
        updatedAt: "PRIVATE_UPDATED",
      },
      {
        id: 21,
        orgUnitId: 99,
        roleId: 8,
        locationId: 4,
        req: "PRIVATE_OTHER_REQ",
        quantity: 10,
        statusId: 5,
      },
    ],
    roles: [
      { id: 7, name: "Engineer", title: "Software Engineer" },
      { id: 8, name: "PRIVATE_OTHER_ROLE", title: "Other" },
    ],
    locations: [
      { id: 3, name: "Adelaide" },
      { id: 4, name: "PRIVATE_OTHER_LOCATION" },
    ],
    rar_statuses: [{ id: 5, name: "Open", color: "#112233" }],
    interview_panel_members: [1, 2, 3, 4].map((employeeId) => ({
      id: employeeId + 100,
      interviewId: 12,
      employeeId,
      finalSummary: "PRIVATE_SUMMARY",
      published: false,
    })),
    interview_question_answers: [{ panelMemberId: 101, note: "PRIVATE_EVIDENCE", rating: 5 }],
    rar_recruiters: [{ rarId: 20, employeeId: 12 }],
  });
  const transaction = fixture.database.transaction.bind(fixture.database);
  fixture.database.transaction = (action) =>
    transaction((tx) =>
      withOperationalScope(
        {
          actorEmployeeId: 999,
          isAdministrator: false,
          employeeIds: [],
          orgUnitIds: [],
        },
        () => action(tx)
      )
    );
  return fixture;
}

export const expectedInterviewJob = {
  interviewId: 12,
  rarId: 20,
  req: "req-123",
  roleName: "Engineer",
  roleTitle: "Software Engineer",
  departmentName: "Engineering",
  locationName: "Adelaide",
  statusName: "Open",
  quantity: 2,
};
