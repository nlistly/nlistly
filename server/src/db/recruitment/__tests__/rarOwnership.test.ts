import { describe, expect, it, vi } from "vitest";
import * as rars from "../rars.js";
import { withOperationalScope } from "../../scope/operationalScope.js";
import type { RarInput } from "@nlistly/shared";
vi.mock("../../index.js", () => ({ db: undefined }));
const scope = { actorEmployeeId: 7, isAdministrator: false, employeeIds: [7, 8], orgUnitIds: [30] };
const base: RarInput = {
  link: "RAR1",
  req: "REQ1",
  roleId: 1,
  locationId: 1,
  quantity: 1,
  statusId: 1,
  why: null,
  notes: null,
};
describe("RAR responsibility validation", () => {
  it("requires explicit department and named owners on new RARs", async () => {
    expect(typeof rars.validateRarOwnership).toBe("function");
    await expect(
      withOperationalScope(scope, () => rars.validateRarOwnership({} as never, base))
    ).rejects.toMatchObject({ status: 400 });
  });
  it("refuses an eligible but unrelated hiring manager without a delegated department", async () => {
    expect(typeof rars.validateRarOwnership).toBe("function");
    await expect(
      withOperationalScope(scope, () =>
        rars.validateRarOwnership({} as never, {
          ...base,
          orgUnitId: 99,
          hiringManagerEmployeeId: 999,
          recruiterEmployeeIds: [7],
        })
      )
    ).rejects.toMatchObject({ status: 403 });
  });
});
