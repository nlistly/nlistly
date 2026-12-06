import { INDUCTION_PHASES } from "@nlistly/shared";
import { fail } from "../../db/induction/common.js";
const invalid = () => fail(400, "induction_invalid_input", "Invalid induction input.");
type Parser<T> = (value: unknown) => T;
export const body = <T extends Record<string, Parser<unknown>>>(
  value: unknown,
  shape: T
): { [K in keyof T]: ReturnType<T[K]> } => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid();
  const source = value as Record<string, unknown>;
  if (Object.keys(source).some((key) => !Object.hasOwn(shape, key))) return invalid();
  return Object.fromEntries(
    Object.entries(shape).map(([key, parse]) => [key, parse(source[key])])
  ) as { [K in keyof T]: ReturnType<T[K]> };
};
export const optional =
  <T>(parse: Parser<T>) =>
  (value: unknown) =>
    value === undefined ? undefined : parse(value);
export const nullable =
  <T>(parse: Parser<T>) =>
  (value: unknown) =>
    value === null ? null : parse(value);
export const nullOnly = (value: unknown) => (value === null ? null : invalid());
export const int = (min: number, max: number) => (v: unknown) =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max ? v : invalid();
export const id = int(1, 4294967295);
export const numberString = (parse: Parser<number>) => (v: unknown) =>
  typeof v === "string" && /^\d{1,10}$/.test(v) ? parse(Number(v)) : invalid();
export const pathId = numberString(id);
export const text =
  (max: number, min = 1) =>
  (v: unknown) =>
    typeof v === "string" && !v.includes("\0") && v.trim().length >= min && v.trim().length <= max
      ? v.trim()
      : invalid();
export const reason = text(2000);
export const bool = (v: unknown) => (typeof v === "boolean" ? v : invalid());
export const choice =
  <const T extends readonly string[]>(choices: T) =>
  (v: unknown): T[number] =>
    typeof v === "string" && choices.includes(v) ? v : invalid();
export const phase = choice(INDUCTION_PHASES);
export const lifecycle = choice(["open", "completed", "cancelled"]);
export const date = nullable((v: unknown) => {
  if (typeof v !== "string" || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(v) || v.startsWith("0000"))
    return invalid();
  const d = new Date(`${v}T00:00:00.000Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v ? invalid() : v;
});
export const instant = nullable((v: unknown) =>
  typeof v === "string" &&
  v.length === 24 &&
  !Number.isNaN(Date.parse(v)) &&
  new Date(v).toISOString() === v
    ? v
    : invalid()
);
export const ids = (v: unknown) =>
  Array.isArray(v) && v.length <= 200 ? [...new Set(v.map(id))].sort((a, b) => a - b) : invalid();
export const pageFields = {
  q: optional(text(100, 0)),
  offset: optional(numberString(int(0, 1_000_000))),
  limit: optional(numberString(int(1, 100))),
};
export const listFields = {
  ...pageFields,
  lifecycle: optional(lifecycle),
  phase: optional(phase),
  source: optional(choice(["manual", "recruitment"])),
  orgUnitId: optional(pathId),
  teamId: optional(pathId),
  cohortId: optional((value) => (value === "none" ? null : pathId(value))),
};
export const query = <T extends Record<string, Parser<unknown>>>(url: string, shape: T) => {
  const params = new URL(url, "http://localhost").searchParams;
  const pairs = [...params];
  if (new Set(params.keys()).size !== pairs.length) return invalid();
  return body(Object.fromEntries(pairs), shape);
};
