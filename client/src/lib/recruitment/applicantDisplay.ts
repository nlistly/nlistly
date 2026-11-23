import type { Applicant } from "@nlistly/shared";

export const STAGE_FALLBACK_HEX = "#94a3b8";

export const stageHexMap: Record<string, string> = {
  New: "#3e7dc2",
  Screened: "#5c6bc0",
  "Technical interview": "#6a52b0",
  "Soft-skills interview": "#8e4a9e",
  "Final assessment": "#00838f",
  Offer: "#00897b",
  Hired: "#43a047",
  "Rejected - Screened": "#e53935",
  "Rejected - Technical interview": "#e53935",
  "Rejected - Soft-skills interview": "#e53935",
  "Rejected - Final assessment": "#e53935",
  "Rejected - Offer": "#e53935",
};

export function stageHex(name: string | null | undefined): string {
  if (!name) return STAGE_FALLBACK_HEX;
  return stageHexMap[name] ?? STAGE_FALLBACK_HEX;
}

export function initials(applicant: Applicant): string {
  const a = (applicant.firstName ?? "").trim();
  const b = (applicant.lastName ?? "").trim();
  const first = a.charAt(0).toUpperCase();
  const last = b.charAt(0).toUpperCase();
  return `${first}${last}` || "?";
}
