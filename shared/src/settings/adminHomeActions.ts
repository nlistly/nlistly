/** Count-only administrative inboxes; review pages retain their own authority gates. */
export const adminHomeActions = {
  feedback: {
    id: "admin-feedback",
    label: "Submitted feedback",
    icon: "mdi-message-text-outline",
    to: "/admin/feedback",
  },
  skillRequests: {
    id: "admin-skill-requests",
    label: "Skills catalogue requests",
    icon: "mdi-book-plus-outline",
    to: "/admin/capability/skills",
  },
} as const;

export type AdminHomeCounts = Record<keyof typeof adminHomeActions, number>;

export function adminHomeDestination(id: string): string | undefined {
  return Object.values(adminHomeActions).find((action) => action.id === id)?.to;
}
