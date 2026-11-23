import { describe, expect, it } from "vitest";
import { validateLineManager } from "../../people/employeeReportingLines.js";

describe("enterprise reporting workforce", () => {
  it("allows active roleless reporting managers without granting application authority", () => {
    expect(() =>
      validateLineManager(
        [{ id: 3, lineManagerId: null, disabled: false, securityRole: null }],
        4,
        3
      )
    ).not.toThrow();
  });
  it("still rejects inactive managers and arbitrary-depth cycles", () => {
    expect(() =>
      validateLineManager(
        [{ id: 3, lineManagerId: null, disabled: true, securityRole: null }],
        4,
        3
      )
    ).toThrow();
    const graph = Array.from({ length: 15 }, (_, index) => ({
      id: index + 1,
      lineManagerId: index === 14 ? 99 : index + 2,
      disabled: false,
      securityRole: null,
    }));
    expect(() => validateLineManager(graph, 99, 1)).toThrow(/cycle/);
  });
});
