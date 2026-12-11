import { and, eq } from "drizzle-orm";
import type { GraduateCommand, GraduatePlacement, GraduateRotationInput } from "@nlistly/shared";
import type { Tx } from "../induction/common.js";
import { lockEmployeeGraph, validateLineManager } from "../people/employeeReportingLines.js";
import { recordTeamChange } from "../people/employees.js";
import * as s from "../schema.js";
import { fail, graduateAudit, graduateDepartment, requireNoOtherProgramme } from "./common.js";

const g = s.graduates;
const r = s.graduateRotations;
const t = s.graduateTemplates;
type ProgrammeCommand = Exclude<GraduateCommand, { kind: "enrol" | "assign-induction-cohort" }>;

async function linkedEmployee(tx: Tx, graduate: typeof g.$inferSelect) {
  if (graduate.sourceEmployeeId !== null) return graduate.sourceEmployeeId;
  const [link] = await tx
    .select({ employeeId: s.applicantProfiles.employeeId })
    .from(s.rarApplicants)
    .innerJoin(s.applicantProfiles, eq(s.applicantProfiles.id, s.rarApplicants.applicantProfileId))
    .where(eq(s.rarApplicants.id, graduate.sourceApplicationId!));
  return link?.employeeId ?? null;
}

async function requirePlacement(
  tx: Tx,
  placement: GraduatePlacement | GraduateRotationInput,
  rotation: boolean,
  employeeId: number | null
) {
  const outside = "outsideDepartment" in placement && placement.outsideDepartment === true;
  if (placement.leadId === null)
    fail(
      409,
      "graduate_placement_required",
      "Assign a placement and rotation lead before starting."
    );
  let internal: Pick<GraduatePlacement, "teamId" | "orgUnitId"> | null = null;
  if (!outside) {
    if (placement.teamId === null || placement.orgUnitId === null)
      fail(409, "graduate_invalid_team", "Choose a team in the selected department.");
    const [team] = await tx
      .select()
      .from(s.teams)
      .where(and(eq(s.teams.id, placement.teamId), graduateDepartment(s.teams.orgUnitId)))
      .for("share");
    if (!team || team.orgUnitId !== placement.orgUnitId)
      fail(409, "graduate_invalid_team", "Choose a team in the selected department.");
    internal = { teamId: team.id, orgUnitId: team.orgUnitId };
  }
  const [lead] = await tx
    .select({ teamId: s.employees.teamId, disabled: s.employees.disabled })
    .from(s.employees)
    .where(and(eq(s.employees.id, placement.leadId), graduateDepartment(s.employees.orgUnitId)));
  if (
    !lead ||
    lead.disabled ||
    (rotation &&
      ((!outside && lead.teamId !== placement.teamId) || placement.leadId === employeeId))
  )
    fail(
      409,
      "graduate_invalid_lead",
      rotation
        ? outside
          ? "Choose an active employee other than the graduate as rotation lead."
          : "Choose an active team member other than the graduate as rotation lead."
        : "Choose an active permanent line manager."
    );
  return { internal, leadId: placement.leadId };
}
async function applyPlacement(
  tx: Tx,
  username: string,
  actor: number,
  graduateId: number,
  employeeId: number,
  placement: Awaited<ReturnType<typeof requirePlacement>>,
  graph: Awaited<ReturnType<typeof lockEmployeeGraph>>
) {
  validateLineManager(graph, employeeId, placement.leadId);
  const [before] = await tx
    .select({
      teamId: s.employees.teamId,
      orgUnitId: s.employees.orgUnitId,
      lineManagerId: s.employees.lineManagerId,
    })
    .from(s.employees)
    .where(eq(s.employees.id, employeeId));
  const after = {
    teamId: placement.internal?.teamId ?? before.teamId,
    orgUnitId: placement.internal?.orgUnitId ?? before.orgUnitId,
    lineManagerId: placement.leadId,
  };
  await tx
    .update(s.employees)
    .set(placement.internal ? after : { lineManagerId: after.lineManagerId })
    .where(eq(s.employees.id, employeeId));
  if (before.teamId !== after.teamId) await recordTeamChange(tx, employeeId, after.teamId);
  await graduateAudit(
    tx,
    username,
    actor,
    employeeId,
    "updated",
    { before, after, graduateId },
    "employee"
  );
}

function validateSchedule(rotations: GraduateRotationInput[]) {
  const internalTeams = rotations.flatMap((row) => (row.teamId === null ? [] : [row.teamId]));
  if (new Set(internalTeams).size !== internalTeams.length)
    fail(400, "graduate_duplicate_placement", "Choose a different team for each rotation.");
  for (const [index, row] of rotations.entries()) {
    const previous = rotations[index - 1];
    // Date windows are [startsOn, endsOn), so consecutive rotations can meet.
    if (previous && previous.endsOn > row.startsOn)
      fail(
        409,
        "graduate_overlapping_rotations",
        "Rotation dates must be ordered and must not overlap."
      );
  }
}
export async function runProgrammeCommand(
  tx: Tx,
  username: string,
  actor: number,
  isAdministrator: boolean,
  command: ProgrammeCommand
) {
  if (command.kind === "template") {
    if (!isAdministrator)
      fail(
        403,
        "graduate_template_denied",
        "Only administrators can configure programme templates."
      );
    const { template, expectedActive } = command;
    // The operational transaction already holds the organisation control lock.
    // It serializes template writers and assignments even when no active row exists.
    const [department] = await tx
      .select({ id: s.orgUnits.id })
      .from(s.orgUnits)
      .where(eq(s.orgUnits.id, template.orgUnitId))
      .for("share");
    if (!department) fail(404, "graduate_department_not_found", "Choose an existing department.");
    const [before] =
      command.id === undefined
        ? []
        : await tx.select().from(t).where(eq(t.id, command.id)).for("update");
    if (command.id !== undefined && !before)
      fail(404, "graduate_template_not_found", "The template no longer exists.");
    if (before && before.revision !== command.revision)
      fail(409, "graduate_template_changed", "The template changed. Reload and try again.");
    if (before && before.orgUnitId !== template.orgUnitId)
      fail(
        409,
        "graduate_template_department_fixed",
        "A template cannot be moved to another department."
      );

    if (template.enabled && !before?.enabled) {
      const [active] = await tx
        .select()
        .from(t)
        .where(and(eq(t.orgUnitId, department.id), eq(t.enabled, true)))
        .for("update");
      const matches = active
        ? expectedActive?.id === active.id && expectedActive.revision === active.revision
        : expectedActive === null;
      if (!matches)
        fail(
          409,
          "graduate_active_template_changed",
          "Reload the workspace and confirm the current active template before activating."
        );
      if (active) {
        const after = { ...active, enabled: false, revision: active.revision + 1 };
        await tx
          .update(t)
          .set({ enabled: false, revision: after.revision })
          .where(eq(t.id, active.id));
        await graduateAudit(
          tx,
          username,
          actor,
          active.id,
          "superseded",
          { before: active, after },
          "graduate_template"
        );
      }
    }
    if (!before) {
      const [created] = await tx.insert(t).values(template).returning({ id: t.id });
      await graduateAudit(
        tx,
        username,
        actor,
        created.id,
        "created",
        { after: template },
        "graduate_template"
      );
      return created.id;
    }
    const after = { ...template, revision: before.revision + 1 };
    await tx.update(t).set(after).where(eq(t.id, before.id));
    await graduateAudit(
      tx,
      username,
      actor,
      before.id,
      "updated",
      { before, after },
      "graduate_template"
    );
    return before.id;
  }
  // Operational authority already locks the organisation and employees in
  // graph order. Use the same reporting validator as ordinary directory edits.
  const graph =
    command.kind === "start" || command.kind === "place" ? await lockEmployeeGraph(tx) : null;
  const [graduate] = await tx
    .select()
    .from(g)
    .where(and(eq(g.id, command.id), graduateDepartment()))
    .for("update");
  if (!graduate) fail(404, "graduate_not_found", "Graduate not found.");
  if (graduate.withdrawnAt) fail(409, "graduate_withdrawn", "This enrolment has been withdrawn.");
  if (graduate.placedAt)
    fail(409, "graduate_already_placed", "This graduate has already been permanently placed.");
  const rows = await tx.select().from(r).where(eq(r.graduateId, graduate.id)).orderBy(r.position);
  if (command.kind === "withdraw") {
    if (rows.some((row) => row.startedAt) || graduate.workforceEmployeeId !== null)
      fail(
        409,
        "graduate_already_started",
        "An enrolment cannot be withdrawn after a rotation has started."
      );
    await tx
      .update(g)
      .set({ withdrawnAt: new Date(), withdrawalReason: command.reason })
      .where(eq(g.id, graduate.id));
    await graduateAudit(tx, username, actor, graduate.id, "withdrawn", { reason: command.reason });
    return graduate.id;
  }
  if (command.kind === "plan") {
    if (rows.length)
      fail(409, "graduate_already_planned", "A programme has already been assigned.");
    const [template] = await tx.select().from(t).where(eq(t.id, command.templateId)).for("share");
    if (
      !template ||
      !template.enabled ||
      template.revision !== command.revision ||
      template.orgUnitId !== graduate.programmeOrgUnitId
    )
      fail(
        409,
        "graduate_template_changed",
        "Choose the current active template for this graduate’s programme department."
      );
    if (command.rotations.length !== template.steps.length)
      fail(400, "graduate_rotation_count", "Plan dates for every rotation in the template.");
    const employee = await linkedEmployee(tx, graduate);
    validateSchedule(command.rotations);
    for (const rotation of command.rotations)
      if (rotation.leadId !== null) await requirePlacement(tx, rotation, true, employee);
    await tx.insert(r).values(
      command.rotations.map((rotation, index) => ({
        ...rotation,
        ...template.steps[index]!,
        graduateId: graduate.id,
        position: index + 1,
      }))
    );
    await tx
      .update(g)
      .set({ templateId: template.id, templateName: template.name })
      .where(eq(g.id, graduate.id));
    await graduateAudit(tx, username, actor, graduate.id, "programme_assigned", {
      templateId: template.id,
      templateRevision: template.revision,
      rotations: command.rotations,
    });
    return graduate.id;
  }
  if (command.kind === "reschedule") {
    const row = rows.find((item) => item.id === command.rotationId);
    if (!row || row.startedAt)
      fail(
        409,
        "graduate_rotation_not_planned",
        "Only a rotation that has not started can be rescheduled."
      );
    const before = {
      teamId: row.teamId,
      orgUnitId: row.orgUnitId,
      leadId: row.leadId,
      ...(row.outsideDepartment ? { outsideDepartment: true } : {}),
      startsOn: row.startsOn,
      endsOn: row.endsOn,
    };
    const { expected, rotation } = command;
    if (
      !!before.outsideDepartment !== !!expected.outsideDepartment ||
      before.teamId !== expected.teamId ||
      before.orgUnitId !== expected.orgUnitId ||
      before.leadId !== expected.leadId ||
      before.startsOn !== expected.startsOn ||
      before.endsOn !== expected.endsOn
    )
      fail(409, "graduate_rotation_changed", "The planned rotation changed. Reload and try again.");
    validateSchedule(rows.map((item) => (item.id === row.id ? rotation : item)));
    if (rotation.leadId === null && row.position === 1)
      fail(409, "graduate_placement_required", "The first rotation needs a placement and lead.");
    if (rotation.leadId !== null)
      await requirePlacement(tx, rotation, true, await linkedEmployee(tx, graduate));
    await tx
      .update(r)
      .set({ ...rotation, outsideDepartment: !!rotation.outsideDepartment })
      .where(eq(r.id, row.id));
    await graduateAudit(tx, username, actor, graduate.id, "rotation_rescheduled", {
      rotationId: row.id,
      before,
      after: rotation,
    });
    return graduate.id;
  }
  if (command.kind === "complete") {
    const active = rows.find((row) => row.startedAt && !row.completedAt);
    if (!active || active.id !== command.rotationId)
      fail(409, "graduate_rotation_not_active", "Only the active rotation can be completed.");
    await tx.update(r).set({ completedAt: new Date() }).where(eq(r.id, active.id));
    await graduateAudit(tx, username, actor, graduate.id, "rotation_completed", {
      rotationId: active.id,
    });
    return graduate.id;
  }
  if (command.kind === "place" && (!rows.length || rows.some((row) => !row.completedAt)))
    fail(409, "graduate_placement_not_ready", "Complete all rotations before permanent placement.");
  const next = rows.find((row) => !row.completedAt);
  if (command.kind === "start" && (!next || next.id !== command.rotationId || next.startedAt))
    fail(409, "graduate_rotation_not_next", "Only the next planned rotation can be started.");

  if (command.kind === "start" && next!.leadId === null)
    fail(
      409,
      "graduate_placement_required",
      "Assign a placement and rotation lead before starting."
    );

  const employeeId = await linkedEmployee(tx, graduate);
  if (
    employeeId === null ||
    (graduate.workforceEmployeeId !== null && graduate.workforceEmployeeId !== employeeId) ||
    !graph?.some((person) => person.id === employeeId && !person.disabled)
  )
    fail(
      409,
      "graduate_employee_link_required",
      "The graduate must be explicitly linked to the same active employee."
    );
  if (command.kind === "start") {
    await requireNoOtherProgramme(tx, employeeId, graduate.id);
    const placement = await requirePlacement(tx, next!, true, employeeId);
    await applyPlacement(tx, username, actor, graduate.id, employeeId, placement, graph);
    await tx.update(g).set({ workforceEmployeeId: employeeId }).where(eq(g.id, graduate.id));
    await tx.update(r).set({ startedAt: new Date() }).where(eq(r.id, next!.id));
    await graduateAudit(tx, username, actor, graduate.id, "rotation_started", {
      rotationId: next!.id,
    });
  } else if (command.kind === "place") {
    const placement = await requirePlacement(tx, command.placement, false, employeeId);
    await applyPlacement(tx, username, actor, graduate.id, employeeId, placement, graph);
    await tx
      .update(g)
      .set({
        placedAt: new Date(),
        finalTeamId: command.placement.teamId,
        finalOrgUnitId: command.placement.orgUnitId,
        finalManagerId: command.placement.leadId,
      })
      .where(eq(g.id, graduate.id));
    await graduateAudit(tx, username, actor, graduate.id, "placed", { ...command.placement });
  }
  return graduate.id;
}
