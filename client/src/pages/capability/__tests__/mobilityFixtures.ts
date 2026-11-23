import type { CapabilityMobilityInterest, CapabilityMobilityRole } from "@nlistly/shared";
export const mobilityRole: CapabilityMobilityRole = {
  id: 9,
  name: "ENG-1",
  title: "Software role",
  requiredQualification: { id: 10, name: "Engineer", disciplineId: 5, disciplineName: "Software" },
  readiness: { state: "not_recorded", requiredCompetencyId: 10 },
  expectations: { state: "not_configured", framework: null },
};
export function interest(
  overrides: Partial<CapabilityMobilityInterest> = {}
): CapabilityMobilityInterest {
  const { expectations: _expectations, ...role } = mobilityRole;
  return {
    id: 70,
    subject: { id: 1, firstName: "Ada", lastName: "One" },
    role,
    message: "Learn cross-team delivery",
    coordinatorNote: null,
    state: "submitted",
    createdAt: "2026-11-09T00:00:00.000Z",
    updatedAt: "2026-11-09T00:00:00.000Z",
    closedAt: null,
    version: 1,
    ...overrides,
  };
}
