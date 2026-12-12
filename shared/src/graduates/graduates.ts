export type GraduateTemplateStep = { title: string; months: number };
export type GraduateTemplateInput = {
  orgUnitId: number;
  name: string;
  enabled: boolean;
  steps: GraduateTemplateStep[];
};
export type GraduateTemplate = Omit<GraduateTemplateInput, "orgUnitId"> & {
  orgUnitId: number | null;
  id: number;
  revision: number;
};
export type GraduateTemplateVersion = Pick<GraduateTemplate, "id" | "revision">;
export type GraduatePlacement = { teamId: number; orgUnitId: number; leadId: number };
export type GraduateRotationInput = {
  teamId: number | null;
  orgUnitId: number | null;
  leadId: number | null;
  outsideDepartment?: boolean;
  startsOn: string;
  endsOn: string;
};
export type GraduateRotation = GraduateRotationInput &
  GraduateTemplateStep & {
    id: number;
    position: number;
    startedAt: string | null;
    completedAt: string | null;
    leadName?: string | null;
    leadNamecode?: string | null;
  };
export type GraduateInductionCohortAssignment =
  | "available"
  | "assigned"
  | "previously-assigned"
  | "withdrawn"
  | "closed"
  | "recruitment-unavailable"
  | "inactive-employee";
export type GraduateSummary = {
  id: number;
  name: string;
  inductionCohortName: string | null;
  inductionCohortAssignment: GraduateInductionCohortAssignment;
  employeeId: number | null;
  linkableApplicantProfileId?: number;
  sourceRarLink?: string | null;
  placementDueRotationId?: number | null;
  sourceApplicationId: number | null;
  programmeOrgUnitId: number;
  templateName: string | null;
  placedAt: string | null;
  withdrawal: { at: string; reason: string } | null;
  placement: GraduatePlacement | null;
  rotations: GraduateRotation[];
};
export type GraduateWorkspace = {
  canConfigureTemplates: boolean;
  graduates: GraduateSummary[];
  templates: GraduateTemplate[];
  employees: { id: number; name: string; teamId: number | null; namecode?: string | null }[];
  teams: { id: number; name: string; orgUnitId: number; department: string }[];
  cohorts: { id: number; name: string }[];
  departments: { id: number; name: string }[];
};
export type GraduateCommand =
  | { kind: "assign-induction-cohort"; id: number; inductionCohortId: number }
  | { kind: "enrol"; employeeId: number; inductionCohortId?: number }
  | {
      kind: "template";
      template: GraduateTemplateInput;
      id?: number;
      revision?: number;
      expectedActive?: GraduateTemplateVersion | null;
    }
  | {
      kind: "plan";
      id: number;
      templateId: number;
      revision: number;
      rotations: GraduateRotationInput[];
    }
  | {
      kind: "reschedule";
      id: number;
      rotationId: number;
      expected: GraduateRotationInput;
      rotation: GraduateRotationInput;
    }
  | { kind: "start" | "complete"; id: number; rotationId: number }
  | { kind: "withdraw"; id: number; reason: string }
  | { kind: "place"; id: number; placement: GraduatePlacement };

export const graduateEnrolmentAction = {
  id: "graduate-enrolment",
  label: "Graduates to enrol",
  icon: "mdi-account-plus-outline",
} as const;
export type GraduateEnrolmentItem = {
  graduateId: number;
  graduateName: string;
  needs: ("employee-link" | "programme" | "induction")[];
};

export const graduatePlacementAction = {
  id: "graduate-rotation-placement",
  label: "Graduate rotations to assign",
  icon: "mdi-calendar-account-outline",
} as const;
export const graduateUpcomingRotationsAction = {
  id: "graduate-upcoming-rotations",
  label: "Upcoming graduate rotations",
  icon: "mdi-calendar-clock-outline",
} as const;
export type GraduatePlacementReminder = {
  graduateId: number;
  graduateName: string;
  rotationId: number;
  title: string;
  startsOn: string;
};
