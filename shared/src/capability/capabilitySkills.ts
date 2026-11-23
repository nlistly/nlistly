export const capabilitySkillRelationships = ["skill", "interest"] as const;
export type CapabilitySkillRelationship = (typeof capabilitySkillRelationships)[number];
export const capabilitySkillRelationshipLabels: Record<CapabilitySkillRelationship, string> = {
  skill: "Skill I have",
  interest: "Skill I want to develop",
};
export type CapabilitySkillCategory = {
  id: number;
  name: string;
  active: boolean;
  version: number;
};
export type CapabilitySkillItem = {
  id: number;
  categoryId: number;
  name: string;
  description: string;
  active: boolean;
  version: number;
};
export type CapabilitySkillsCatalogue = {
  categories: CapabilitySkillCategory[];
  items: CapabilitySkillItem[];
};
export type CapabilityEmployeeSkillEntry = {
  id: number;
  itemId: number;
  relationship: CapabilitySkillRelationship;
  addedAt: string;
};
export type CapabilitySkillsPerson = {
  id: number;
  name: string;
  entries: Pick<CapabilityEmployeeSkillEntry, "itemId" | "relationship">[];
};
export type CapabilitySkillsProfile = {
  employeeId: number;
  name: string;
  canEdit: boolean;
  entries: CapabilityEmployeeSkillEntry[];
};
export type CapabilitySkillRequest = {
  id: number;
  employeeId: number;
  employeeName: string;
  categoryId: number | null;
  name: string;
  reason: string;
  state: "pending" | "approved" | "rejected" | "superseded";
  itemId: number | null;
  /** Retained only when an older duplicate pending request was consolidated. */
  supersededByRequestId: number | null;
  decisionReason: string | null;
  createdAt: string;
  decidedAt: string | null;
  version: number;
};
export type CapabilitySkillsAdministration = CapabilitySkillsCatalogue & {
  requests: CapabilitySkillRequest[];
};
export type CapabilitySkillRequestInput = {
  categoryId: number | null;
  name: string;
  reason?: string;
};
export type CapabilitySkillRequestDecision =
  | { version: number; decision: "reject"; decisionReason: string }
  | { version: number; decision: "approve"; decisionReason: string; itemId: number }
  | {
      version: number;
      decision: "approve";
      decisionReason: string;
      itemId: null;
      categoryId: number;
      name: string;
      description: string;
    };
