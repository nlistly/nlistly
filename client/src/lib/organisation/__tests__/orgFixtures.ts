import type { OrgDirectoryPerson } from "@nlistly/shared";

export function person(id: number, changes: Partial<OrgDirectoryPerson> = {}): OrgDirectoryPerson {
  return {
    id,
    firstName: `Person ${id}`,
    lastName: "Example",
    namecode: `P${id}`,
    title: null,
    teamId: null,
    teamName: null,
    lineManagerId: null,
    orgUnitId: 1,
    orgUnitName: "SDG",
    disabled: false,
    ...changes,
  };
}

export function syntheticOrg(count = 1200): OrgDirectoryPerson[] {
  return Array.from({ length: count }, (_, i) => {
    const id = i + 1;
    const teamId = id % 9 === 0 ? null : id % 17;
    const orgUnitId = teamId === null ? 1 : (teamId % 3) + 1;
    return person(id, {
      firstName: id % 19 === 0 ? "Same" : `Fictional ${id}`,
      lastName: id % 19 === 0 ? "Name" : "Colleague",
      lineManagerId:
        id === 1 || id === count ? null : id <= 16 ? id - 1 : 1 + Math.floor((id - 17) / 30),
      teamId,
      teamName: teamId === null ? null : `Team ${teamId} R&D`,
      orgUnitId,
      orgUnitName: `Unit ${orgUnitId}`,
      disabled: id === 7,
      title: id % 5 === 0 ? null : "Engineer",
    });
  });
}
