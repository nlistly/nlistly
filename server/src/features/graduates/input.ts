import type {
  GraduateCommand,
  GraduatePlacement,
  GraduateRotationInput,
  GraduateTemplateInput,
} from "@nlistly/shared";

const object = (input: unknown): Record<string, unknown> | undefined =>
  input !== null && typeof input === "object" && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : undefined;
const only = (input: Record<string, unknown>, keys: string[]) =>
  Object.keys(input).every((key) => keys.includes(key));
const integer = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
const id = (value: unknown): value is number => integer(value, 1, 4294967295);
const text = (value: unknown, max: number) =>
  typeof value === "string" && value.length <= max && !value.includes("\0")
    ? value.trim()
    : undefined;
const calendarDay = (value: unknown): value is string =>
  typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}$/u.test(value) &&
  !value.startsWith("0000-") &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString().slice(0, 10) === value;

function placement(input: Record<string, unknown>): GraduatePlacement | undefined {
  const { teamId, orgUnitId, leadId } = input;
  if (id(teamId) && id(orgUnitId) && id(leadId)) return { teamId, orgUnitId, leadId };
}
function rotation(input: unknown): GraduateRotationInput | undefined {
  const row = object(input);
  if (
    !row ||
    !only(row, ["teamId", "orgUnitId", "leadId", "outsideDepartment", "startsOn", "endsOn"])
  )
    return;
  const { startsOn, endsOn, teamId, orgUnitId, leadId, outsideDepartment } = row;
  if (!calendarDay(startsOn) || !calendarDay(endsOn) || startsOn >= endsOn) return;
  if (outsideDepartment === true) {
    if (teamId === null && orgUnitId === null && id(leadId))
      return { teamId, orgUnitId, leadId, outsideDepartment, startsOn, endsOn };
    return;
  }
  if (outsideDepartment !== undefined && outsideDepartment !== false) return;
  const basis = placement(row);
  if (basis) return { ...basis, startsOn, endsOn };
  if (teamId === null && orgUnitId === null && leadId === null)
    return { teamId, orgUnitId, leadId, startsOn, endsOn };
}
function template(input: unknown): GraduateTemplateInput | undefined {
  const form = object(input);
  if (!form || !only(form, ["orgUnitId", "name", "enabled", "steps"])) return;
  const name = text(form.name, 150);
  if (
    !id(form.orgUnitId) ||
    !name ||
    typeof form.enabled !== "boolean" ||
    !Array.isArray(form.steps) ||
    form.steps.length < 1 ||
    form.steps.length > 12
  )
    return;
  const steps = [];
  for (const raw of form.steps) {
    const row = object(raw);
    if (!row || !only(row, ["title", "months"])) return;
    const title = text(row.title, 150);
    if (!title || !integer(row.months, 1, 36)) return;
    steps.push({ title, months: row.months });
  }
  return { orgUnitId: form.orgUnitId, name, enabled: form.enabled, steps };
}

export function parseGraduateCommand(input: unknown): GraduateCommand | undefined {
  const body = object(input);
  if (!body) return;
  const { kind, employeeId, inductionCohortId, revision, templateId, rotationId } = body;
  const graduateId = body.id;
  switch (kind) {
    case "assign-induction-cohort":
      if (
        only(body, ["kind", "id", "inductionCohortId"]) &&
        id(graduateId) &&
        id(inductionCohortId)
      )
        return { kind, id: graduateId, inductionCohortId };
      break;
    case "enrol":
      if (
        only(body, ["kind", "employeeId", "inductionCohortId"]) &&
        id(employeeId) &&
        (inductionCohortId === undefined || id(inductionCohortId))
      )
        return { kind, employeeId, inductionCohortId };
      break;
    case "template": {
      const parsed = template(body.template);
      if (!parsed || !only(body, ["kind", "template", "id", "revision", "expectedActive"])) break;
      const raw = body.expectedActive;
      const seen = object(raw);
      if (
        raw !== undefined &&
        raw !== null &&
        (!seen ||
          !only(seen, ["id", "revision"]) ||
          !id(seen.id) ||
          !integer(seen.revision, 1, 2147483647))
      )
        break;
      const expectedActive =
        raw === null
          ? null
          : seen && id(seen.id) && integer(seen.revision, 1, 2147483647)
            ? { id: seen.id, revision: seen.revision }
            : undefined;
      const base = {
        kind: "template" as const,
        template: parsed,
        ...(expectedActive !== undefined ? { expectedActive } : {}),
      };
      if (graduateId === undefined && revision === undefined) return base;
      if (id(graduateId) && integer(revision, 1, 2147483646))
        return { ...base, id: graduateId, revision };
      break;
    }
    case "withdraw": {
      const reason = text(body.reason, 1000);
      if (only(body, ["kind", "id", "reason"]) && id(graduateId) && reason)
        return { kind, id: graduateId, reason };
      break;
    }
    case "plan": {
      if (
        !only(body, ["kind", "id", "templateId", "revision", "rotations"]) ||
        !id(graduateId) ||
        !id(templateId) ||
        !integer(revision, 1, 2147483647) ||
        !Array.isArray(body.rotations) ||
        body.rotations.length < 1 ||
        body.rotations.length > 12
      )
        break;
      const rotations = body.rotations.map(rotation);
      if (rotations.every((row) => row !== undefined) && rotations[0]?.leadId != null)
        return { kind, id: graduateId, templateId, revision, rotations };
      break;
    }
    case "reschedule": {
      const expected = rotation(body.expected),
        updated = rotation(body.rotation);
      if (
        only(body, ["kind", "id", "rotationId", "expected", "rotation"]) &&
        id(graduateId) &&
        id(rotationId) &&
        expected &&
        updated
      )
        return { kind, id: graduateId, rotationId, expected, rotation: updated };
      break;
    }
    case "start":
    case "complete":
      if (only(body, ["kind", "id", "rotationId"]) && id(graduateId) && id(rotationId))
        return { kind, id: graduateId, rotationId };
      break;
    case "place": {
      const raw = object(body.placement);
      if (
        !raw ||
        !only(raw, ["teamId", "orgUnitId", "leadId"]) ||
        !only(body, ["kind", "id", "placement"])
      )
        break;
      const parsed = placement(raw);
      if (parsed && id(graduateId)) return { kind, id: graduateId, placement: parsed };
      break;
    }
  }
}
