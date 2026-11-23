import { vuetiwatchThemeNames, type ThemeMode } from "../index.js";

export const FEEDBACK_MAX_NOTES = 5000;
/** Page/theme/time are client-reported context, never authorization or identity. */
export type FeedbackInput = {
  submissionId: string;
  notes: string;
  pagePath: string;
  themeName: string;
  themeMode: ThemeMode;
  capturedAt: string;
};
export type UserFeedback = FeedbackInput & {
  id: number;
  employeeId: number | null;
  submitterName: string;
  createdAt: string;
};
export function feedbackInputError(input: unknown): string | null {
  if (!input || typeof input !== "object" || Array.isArray(input))
    return "Provide feedback notes and context.";
  const value = input as Record<string, unknown>;
  if (
    Object.keys(value).some(
      (key) =>
        !["submissionId", "notes", "pagePath", "themeName", "themeMode", "capturedAt"].includes(key)
    )
  )
    return "Unknown feedback fields.";
  if (
    typeof value.notes !== "string" ||
    !value.notes.trim() ||
    value.notes.length > FEEDBACK_MAX_NOTES ||
    value.notes.includes("\0")
  )
    return `Enter notes between 1 and ${FEEDBACK_MAX_NOTES} characters.`;
  if (
    typeof value.pagePath !== "string" ||
    value.pagePath.length > 500 ||
    !value.pagePath.startsWith("/") ||
    value.pagePath.startsWith("//") ||
    /[?#\u0000-\u001f\u007f]/.test(value.pagePath)
  )
    return "Provide an application page path without a query string or fragment.";
  if (
    typeof value.themeName !== "string" ||
    !["light", "dark", ...vuetiwatchThemeNames].includes(value.themeName)
  )
    return "Provide a recognised active theme.";
  if (!["light", "dark", "system"].includes(value.themeMode as string))
    return "Provide a recognised theme mode.";
  if (
    typeof value.capturedAt !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value.capturedAt) ||
    !Number.isFinite(Date.parse(value.capturedAt)) ||
    new Date(value.capturedAt).toISOString() !== value.capturedAt
  )
    return "Provide the captured date and time.";
  if (
    typeof value.submissionId !== "string" ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(
      value.submissionId
    )
  )
    return "Provide a valid submission identifier.";
  return null;
}
