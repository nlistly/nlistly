import { describe, expect, it } from "vitest";
import type { CapabilitySkillsCatalogue, CapabilitySkillsPerson } from "@nlistly/shared";
import {
  filterSkillItems,
  filterSkillPeople,
  filterSkillProfileEntries,
  skillPickerItems,
  skillRows,
} from "@/lib/capability/capabilitySkills";

const catalogue: CapabilitySkillsCatalogue = {
  categories: [
    { id: 1, name: "Programming languages", active: true, version: 1 },
    { id: 2, name: "Creative", active: true, version: 1 },
    { id: 3, name: "Legacy", active: false, version: 1 },
  ],
  items: [
    {
      id: 10,
      name: "C++",
      categoryId: 1,
      description: "Systems programming",
      active: true,
      version: 1,
    },
    { id: 11, name: "Photography", categoryId: 2, description: "Images", active: true, version: 1 },
    { id: 12, name: "BASIC", categoryId: 3, description: "Historical", active: true, version: 1 },
    { id: 13, name: "Pascal", categoryId: 1, description: "Retained", active: false, version: 1 },
  ],
};
const people: CapabilitySkillsPerson[] = [
  {
    id: 1,
    name: "Ada One",
    entries: [
      { itemId: 10, relationship: "skill" },
      { itemId: 11, relationship: "interest" },
    ],
  },
  {
    id: 2,
    name: "Bob Two",
    entries: [
      { itemId: 10, relationship: "interest" },
      { itemId: 11, relationship: "skill" },
    ],
  },
  { id: 3, name: "Cam Three", entries: [{ itemId: 12, relationship: "skill" }] },
];

describe("skills catalogue and reporting-tree filters", () => {
  it("limits pickers to active entries in active categories while retaining archived labels", () => {
    expect(filterSkillItems(catalogue, { active: "active" }).map((item) => item.id)).toEqual([
      10, 11,
    ]);
    expect(
      filterSkillItems(catalogue, { search: "SYSTEMS", categoryId: 1 }).map((item) => item.id)
    ).toEqual([10]);
    expect(skillRows(catalogue).find((item) => item.id === 12)).toMatchObject({
      categoryName: "Legacy",
      available: false,
    });
    expect(filterSkillItems(catalogue, { active: "archived" }).map((item) => item.id)).toEqual([
      12, 13,
    ]);
    expect(skillPickerItems(skillRows(catalogue))[0]).toMatchObject({
      id: 10,
      name: "C++ · Programming languages",
    });
  });
  it("matches the same shared skill according to each employee's relationship, without combining different entries", () => {
    expect(
      filterSkillPeople(people, catalogue, { itemId: 10, relationship: "skill" }).map(
        (person) => person.id
      )
    ).toEqual([1]);
    expect(
      filterSkillPeople(people, catalogue, {
        itemId: 10,
        relationship: "interest",
        search: "bOB",
      }).map((person) => person.id)
    ).toEqual([2]);
    expect(
      filterSkillPeople(people, catalogue, { itemId: 10, categoryId: 2, relationship: "skill" })
    ).toEqual([]);
    expect(
      filterSkillPeople(people, catalogue, { categoryId: 1, relationship: "interest" }).map(
        (person) => person.id
      )
    ).toEqual([2]);
    expect(filterSkillPeople(people, catalogue, {}).map((person) => person.id)).toEqual([1, 2, 3]);
    expect(filterSkillPeople(people, catalogue, { itemId: 999 })).toEqual([]);
  });
  it("filters retained profile links by employee relationship as well as catalogue text and category", () => {
    const entries = [
      { id: 100, itemId: 10, relationship: "skill" as const, addedAt: "2026-11-01" },
      { id: 101, itemId: 13, relationship: "interest" as const, addedAt: "2026-11-01" },
      { id: 102, itemId: 999, relationship: "interest" as const, addedAt: "2026-11-01" },
    ];
    expect(
      filterSkillProfileEntries(entries, catalogue, { relationship: "skill" }).map(
        (entry) => entry.id
      )
    ).toEqual([100]);
    expect(
      filterSkillProfileEntries(entries, catalogue, {
        relationship: "interest",
        search: "pASc",
        categoryId: 1,
      })
    ).toMatchObject([{ id: 101, name: "Pascal", available: false }]);
    expect(
      filterSkillProfileEntries(entries, catalogue, { relationship: "interest" }).map(
        (entry) => entry.name
      )
    ).toEqual(["Pascal", "Entry unavailable"]);
  });
});
