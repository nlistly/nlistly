import { describe, expect, it } from "vitest";
import {
  planWorkdayImport,
  validateWorkdayOptions,
  type WorkdayImportContext,
} from "../workdayImport.js";
const context: WorkdayImportContext = {
  options: {
    roles: [{ id: 4, name: "Engineer", title: "Engineer" }],
    locations: [{ id: 7, name: "Adelaide" }],
    statuses: [{ id: 1, name: "Planned", sortOrder: 1, stage: "start" }],
  },
  workflow: { states: [{ id: 1, name: "New", sortOrder: 1, section: "entry" }] },
  existingRars: [],
  existingApplicants: [],
};
const ownership = { orgUnitId: 30, hiringManagerEmployeeId: 8, recruiterEmployeeIds: [7] };
describe("Workday explicit organisational ownership", () => {
  it("validates numeric responsibility separately from vendor display-name defaults", () => {
    expect(validateWorkdayOptions({ ownership })).toEqual({ ownership });
    expect(
      validateWorkdayOptions({ ownership: { ...ownership, recruiterEmployeeIds: ["Jane"] } })
    ).toBeUndefined();
    expect(
      validateWorkdayOptions({ ownership: { ...ownership, orgUnitId: "SDG" } })
    ).toBeUndefined();
  });
  it("requires reviewed ownership for new RARs and copies it without creator inference", () => {
    const csv = "Requisition ID,Role,Location\nREQ-1,Engineer,Adelaide";
    expect(planWorkdayImport(csv, context).preview.issues).toContainEqual(
      expect.objectContaining({ message: expect.stringContaining("ownership") })
    );
    const plan = planWorkdayImport(csv, context, { ownership });
    expect(plan.preview.issues).toEqual([]);
    expect(plan.requisitions[0]?.input).toMatchObject(ownership);
  });
});
