export const capabilityHomeActions = {
  overdue: {
    id: "capability-development-overdue",
    label: "Overdue development actions and targets",
    icon: "mdi-calendar-alert-outline",
    to: "/capability/development",
  },
  dueSoon: {
    id: "capability-development-due",
    label: "Development actions and targets due within 30 days",
    icon: "mdi-calendar-clock-outline",
    to: "/capability/development",
  },
  proposals: {
    id: "capability-development-proposals",
    label: "Development proposals to consider",
    icon: "mdi-lightbulb-outline",
    to: "/capability/development",
  },
  selfAssessments: {
    id: "capability-self-assessments",
    label: "Competency self-assessments to finish",
    icon: "mdi-account-edit-outline",
    to: "/capability/reviews",
  },
  reviews: {
    id: "capability-reviews",
    label: "Competency assessments to review",
    icon: "mdi-clipboard-check-outline",
    to: "/capability/team",
  },
  decisions: {
    id: "capability-decisions",
    label: "Competency assessments awaiting your decision",
    icon: "mdi-certificate-outline",
    to: "/capability/discipline",
  },
  interests: {
    id: "capability-mobility-new",
    label: "New mobility interests to acknowledge",
    icon: "mdi-account-switch-outline",
    to: "/capability/mobility/inbox",
  },
} as const;

export type CapabilityHomeCounts = Record<keyof typeof capabilityHomeActions, number>;

export function capabilityHomeDestination(id: string): string | undefined {
  return Object.values(capabilityHomeActions).find((action) => action.id === id)?.to;
}
