import type {
  CapabilitySkillRequest,
  CapabilitySkillsAdministration,
  CapabilitySkillsPerson,
  CapabilitySkillsProfile,
} from "@nlistly/shared";
import { response } from "./helpers";

export const skillsCatalogue: CapabilitySkillsAdministration = {
  categories: [
    { id: 1, name: "Engineering", active: true, version: 2 },
    { id: 2, name: "Creative", active: true, version: 1 },
    { id: 3, name: "Legacy", active: false, version: 1 },
  ],
  items: [
    {
      id: 10,
      name: "TypeScript",
      categoryId: 1,
      description: "Typed applications",
      active: true,
      version: 3,
    },
    {
      id: 11,
      name: "Photography",
      categoryId: 2,
      description: "Images",
      active: true,
      version: 1,
    },
    {
      id: 12,
      name: "Drawing",
      categoryId: 2,
      description: "Historical entry",
      active: false,
      version: 2,
    },
    {
      id: 13,
      name: "BASIC",
      categoryId: 3,
      description: "Legacy category",
      active: true,
      version: 1,
    },
  ],
  requests: [],
};
export const skillPeople: CapabilitySkillsPerson[] = [
  {
    id: 1,
    name: "Ada One",
    entries: [
      { itemId: 10, relationship: "skill" },
      { itemId: 12, relationship: "interest" },
    ],
  },
  { id: 2, name: "Morgan Two", entries: [{ itemId: 11, relationship: "interest" }] },
  { id: 3, name: "Sam Three", entries: [{ itemId: 13, relationship: "skill" }] },
];
export function skillProfile(id: number): CapabilitySkillsProfile {
  const person = skillPeople.find((person) => person.id === id);
  if (!person) throw new Error(`Unknown fixture employee: ${id}`);
  return {
    employeeId: id,
    name: person.name,
    canEdit: id === 1,
    entries: person.entries.map((entry, index) => ({
      id: id * 100 + index + 1,
      ...entry,
      addedAt: "2026-11-01T00:00:00.000Z",
    })),
  };
}
export const skillRequest: CapabilitySkillRequest = {
  id: 50,
  employeeId: 1,
  employeeName: "Ada One",
  categoryId: null,
  name: "Rust",
  reason: "Systems development",
  state: "pending",
  itemId: null,
  supersededByRequestId: null,
  decisionReason: null,
  createdAt: "2026-11-01T00:00:00.000Z",
  decidedAt: null,
  version: 2,
};
export function skillsRead(url: string, init?: RequestInit): Response {
  if (init?.method && init.method !== "GET") throw new Error(`Unexpected write: ${url}`);
  if (url === "/api/capability/skills/catalogue") return response(skillsCatalogue);
  if (url === "/api/capability/skills/people") return response(skillPeople);
  if (url === "/api/capability/skills/requests") return response([skillRequest]);
  if (url === "/api/capability/skills/admin")
    return response({ ...skillsCatalogue, requests: [skillRequest] });
  const match = /^\/api\/capability\/skills\/profiles\/(\d+)$/.exec(url);
  if (match) return response(skillProfile(Number(match[1])));
  throw new Error(`Unexpected API: ${url}`);
}
export function skillWrites(calls: [string, RequestInit?][]) {
  return calls
    .filter(([, init]) => init?.method && init.method !== "GET")
    .map(([url, init]) => ({
      url,
      method: init!.method,
      body: init!.body === undefined ? undefined : (JSON.parse(String(init!.body)) as object),
    }));
}
