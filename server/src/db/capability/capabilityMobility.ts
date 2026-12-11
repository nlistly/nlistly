import { and, asc, desc, eq, inArray, isNull, ne, type SQL } from "drizzle-orm";
import {
  qualificationReadiness,
  type CapabilityMobilityInterest,
  type CapabilityMobilityRole,
  type SecurityRole,
} from "@nlistly/shared";
import { db } from "../index.js";
import { enrichFrameworkSnapshots } from "./capabilitySnapshotCodes.js";
import {
  auditEvents,
  capabilityMobilityCoordinatorDepartments,
  capabilityMobilityInterests,
  competencies,
  competencyFrameworkVersions,
  disciplines,
  employeeCompetencyAwards,
  employees,
  roles,
} from "../schema.js";
import { resolveCapabilityActor } from "../../features/capability/capabilityAccess.js";
import { CapabilityError } from "../../features/capability/capabilityError.js";
import {
  inputObject,
  plainText,
  positiveInteger,
} from "../../features/capability/capabilityInput.js";
type Database = typeof db;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
async function actorFrom(tx: Transaction, username: string) {
  return resolveCapabilityActor(username, async () => {
    const [row] = await tx.select().from(employees).where(eq(employees.namecode, username));
    return row
      ? {
          id: row.id,
          username: row.namecode,
          securityRole: row.securityRole as SecurityRole | null,
          disabled: row.disabled,
        }
      : undefined;
  });
}
async function roleCatalogue(
  tx: Transaction,
  employeeId: number
): Promise<CapabilityMobilityRole[]> {
  const rows = await tx
    .select({
      id: roles.id,
      name: roles.name,
      title: roles.title,
      competencyId: competencies.id,
      competencyName: competencies.name,
      disciplineId: disciplines.id,
      disciplineName: disciplines.name,
    })
    .from(roles)
    .innerJoin(competencies, eq(roles.competencyId, competencies.id))
    .innerJoin(disciplines, eq(competencies.disciplineId, disciplines.id))
    .orderBy(asc(roles.id));
  const awards = await tx
    .select({ competencyId: employeeCompetencyAwards.competencyId })
    .from(employeeCompetencyAwards)
    .where(
      and(
        eq(employeeCompetencyAwards.employeeId, employeeId),
        isNull(employeeCompetencyAwards.revokedAt)
      )
    );
  const definitions = await tx
    .select()
    .from(competencyFrameworkVersions)
    .where(ne(competencyFrameworkVersions.state, "draft"))
    .orderBy(desc(competencyFrameworkVersions.revision));
  const visible = [
    ...new Map(
      rows.flatMap((row) => {
        const framework = definitions.find((f) => f.competencyId === row.competencyId);
        return framework?.state === "published" ? [[framework.id, framework] as const] : [];
      })
    ).values(),
  ];
  const snapshots = await enrichFrameworkSnapshots(
    tx,
    visible.map((framework) => framework.snapshot)
  );
  const byFramework = new Map(visible.map((framework, index) => [framework.id, snapshots[index]!]));
  const active = awards.map((a) => ({ ...a, revokedAt: null }));
  return rows.map((row) => {
    const framework = definitions.find((f) => f.competencyId === row.competencyId);
    return {
      id: row.id,
      name: row.name,
      title: row.title,
      requiredQualification: {
        id: row.competencyId,
        name: row.competencyName,
        disciplineId: row.disciplineId,
        disciplineName: row.disciplineName,
      },
      readiness: qualificationReadiness(row.competencyId, active),
      expectations:
        framework?.state === "published"
          ? {
              state: "configured",
              framework: {
                id: framework.id,
                revision: framework.revision,
                snapshot: byFramework.get(framework.id)!,
                publishedAt: framework.publishedAt?.toISOString() ?? null,
              },
            }
          : { state: "not_configured", framework: null },
    };
  });
}
async function readInterests(tx: Transaction, where: SQL): Promise<CapabilityMobilityInterest[]> {
  const rows = await tx
    .select({
      interest: capabilityMobilityInterests,
      subject: { id: employees.id, firstName: employees.firstName, lastName: employees.lastName },
      role: { id: roles.id, name: roles.name, title: roles.title },
      requiredQualification: {
        id: competencies.id,
        name: competencies.name,
        disciplineId: disciplines.id,
        disciplineName: disciplines.name,
      },
    })
    .from(capabilityMobilityInterests)
    .innerJoin(employees, eq(capabilityMobilityInterests.employeeId, employees.id))
    .innerJoin(roles, eq(capabilityMobilityInterests.roleId, roles.id))
    .innerJoin(competencies, eq(roles.competencyId, competencies.id))
    .innerJoin(disciplines, eq(competencies.disciplineId, disciplines.id))
    .where(where)
    .orderBy(desc(capabilityMobilityInterests.id));
  const ids = [...new Set(rows.map((r) => r.subject.id))];
  const awards = ids.length
    ? await tx
        .select({
          employeeId: employeeCompetencyAwards.employeeId,
          competencyId: employeeCompetencyAwards.competencyId,
        })
        .from(employeeCompetencyAwards)
        .where(
          and(
            inArray(employeeCompetencyAwards.employeeId, ids),
            isNull(employeeCompetencyAwards.revokedAt)
          )
        )
    : [];
  return rows.map(({ interest: r, subject, role, requiredQualification }) => ({
    id: r.id,
    subject,
    role: {
      ...role,
      requiredQualification,
      readiness: qualificationReadiness(
        requiredQualification.id,
        awards
          .filter((a) => a.employeeId === subject.id)
          .map((a) => ({ competencyId: a.competencyId, revokedAt: null }))
      ),
    },
    message: r.message,
    coordinatorNote: r.coordinatorNote,
    state: r.state,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    closedAt: r.closedAt?.toISOString() ?? null,
    version: r.version,
  }));
}
const notFound = () => new CapabilityError(404, "not_found", "Record not found");
const conflict = (code: string, message: string) => new CapabilityError(409, code, message);
const now = () => {
  const time = new Date();
  time.setUTCMilliseconds(0);
  return time;
};
export type CapabilityMobilityStore = ReturnType<typeof createCapabilityMobilityStore>;
export function createCapabilityMobilityStore(database: Database = db) {
  async function mutate(
    id: number,
    value: unknown,
    username: string,
    command: "withdraw" | "acknowledge" | "close"
  ) {
    const body = inputObject(value, command === "withdraw" ? ["version"] : ["version", "note"]);
    const version = positiveInteger(body.version);
    const note = command === "withdraw" ? undefined : plainText(body.note, 4000);
    return database.transaction(
      async (tx) => {
        const initial = await actorFrom(tx, username);
        const [before] = await tx
          .select({
            employeeId: capabilityMobilityInterests.employeeId,
            roleId: capabilityMobilityInterests.roleId,
          })
          .from(capabilityMobilityInterests)
          .where(eq(capabilityMobilityInterests.id, id));
        if (!before || (command === "withdraw" && before.employeeId !== initial.employeeId))
          throw notFound();
        // All relevant employees first, ascending. Scope/role/interest reads may
        // wait but may NEVER discover and acquire a new employee afterwards.
        const participants = await tx
          .select({ id: employees.id, orgUnitId: employees.orgUnitId })
          .from(employees)
          .where(
            inArray(
              employees.id,
              [...new Set([initial.employeeId, before.employeeId])].sort((a, b) => a - b)
            )
          )
          .orderBy(asc(employees.id))
          .for("update");
        const actor = await actorFrom(tx, username);
        if (command !== "withdraw") {
          const subject = participants.find((person) => person.id === before.employeeId);
          if (!subject) throw notFound();
          const [appointment] = await tx
            .select({ orgUnitId: capabilityMobilityCoordinatorDepartments.orgUnitId })
            .from(capabilityMobilityCoordinatorDepartments)
            .where(
              and(
                eq(capabilityMobilityCoordinatorDepartments.employeeId, actor.employeeId),
                eq(capabilityMobilityCoordinatorDepartments.orgUnitId, subject.orgUnitId)
              )
            )
            .for("share");
          if (!appointment) throw notFound();
        }
        await tx
          .select({ id: roles.id })
          .from(roles)
          .where(eq(roles.id, before.roleId))
          .for("share");
        const [row] = await tx
          .select()
          .from(capabilityMobilityInterests)
          .where(eq(capabilityMobilityInterests.id, id))
          .for("update");
        if (!row || row.employeeId !== before.employeeId || row.roleId !== before.roleId)
          throw conflict("routing_changed", "Interest routing changed; refresh before retrying");
        if (command === "withdraw" && row.employeeId !== actor.employeeId) throw notFound();
        if (row.version !== version)
          throw conflict(
            "stale_version",
            "Refresh and compare before saving; your entered text has not been applied"
          );
        if (
          (row.state !== "submitted" && row.state !== "acknowledged") ||
          (command === "acknowledge" && row.state !== "submitted")
        )
          throw conflict("invalid_state", "This interest no longer permits that transition");
        const state =
          command === "withdraw" ? "withdrawn" : command === "close" ? "closed" : "acknowledged";
        await tx
          .update(capabilityMobilityInterests)
          .set({
            state,
            coordinatorNote: note,
            closedAt: state === "closed" ? now() : null,
            updatedAt: now(),
            version: version + 1,
          })
          .where(eq(capabilityMobilityInterests.id, id));
        await tx.insert(auditEvents).values({
          entityType: "capability_mobility_interest",
          entityId: id,
          action: `interest_${state}`,
          changedBy: username,
          changedByEmployeeId: actor.employeeId,
          details: {
            employeeId: row.employeeId,
            roleId: row.roleId,
            beforeState: row.state,
            state,
            version: version + 1,
          },
        });
        return (await readInterests(tx, eq(capabilityMobilityInterests.id, id)))[0]!;
      },
      { isolationLevel: "read committed" }
    );
  }
  return {
    async createInterest(value: unknown, username: string) {
      const body = inputObject(value, ["roleId", "message"]);
      const roleId = positiveInteger(body.roleId);
      const message = plainText(body.message, 2000, true);
      return database.transaction(
        async (tx) => {
          const initial = await actorFrom(tx, username);
          await tx
            .select({ id: employees.id })
            .from(employees)
            .where(eq(employees.id, initial.employeeId))
            .for("update");
          const actor = await actorFrom(tx, username);
          const [role] = await tx
            .select({ id: roles.id })
            .from(roles)
            .where(eq(roles.id, roleId))
            .for("share");
          if (!role) throw notFound();
          const [existing] = await tx
            .select({ id: capabilityMobilityInterests.id })
            .from(capabilityMobilityInterests)
            .where(
              and(
                eq(capabilityMobilityInterests.employeeId, actor.employeeId),
                eq(capabilityMobilityInterests.roleId, roleId),
                inArray(capabilityMobilityInterests.state, ["submitted", "acknowledged"])
              )
            )
            .for("update");
          if (existing)
            throw conflict("interest_exists", "An active interest already exists for this role");
          const [{ id }] = await tx
            .insert(capabilityMobilityInterests)
            .values({
              employeeId: actor.employeeId,
              roleId,
              message,
              state: "submitted",
              createdByEmployeeId: actor.employeeId,
            })
            .returning({ id: capabilityMobilityInterests.id });
          await tx.insert(auditEvents).values({
            entityType: "capability_mobility_interest",
            entityId: id,
            action: "interest_submitted",
            changedBy: username,
            changedByEmployeeId: actor.employeeId,
            details: { employeeId: actor.employeeId, roleId, state: "submitted", version: 1 },
          });
          return (await readInterests(tx, eq(capabilityMobilityInterests.id, id)))[0]!;
        },
        { isolationLevel: "read committed" }
      );
    },
    withdrawInterest: (id: number, value: unknown, username: string) =>
      mutate(id, value, username, "withdraw"),
    acknowledgeInterest: (id: number, value: unknown, username: string) =>
      mutate(id, value, username, "acknowledge"),
    closeInterest: (id: number, value: unknown, username: string) =>
      mutate(id, value, username, "close"),
    async listInterests(
      username: string,
      scope: "own" | "inbox" = "own"
    ): Promise<CapabilityMobilityInterest[]> {
      return database.transaction(
        async (tx) => {
          const actor = await actorFrom(tx, username);
          if (scope === "own")
            return readInterests(tx, eq(capabilityMobilityInterests.employeeId, actor.employeeId));
          const departments = await tx
            .select({ id: capabilityMobilityCoordinatorDepartments.orgUnitId })
            .from(capabilityMobilityCoordinatorDepartments)
            .where(eq(capabilityMobilityCoordinatorDepartments.employeeId, actor.employeeId));
          if (!departments.length) throw notFound();
          return readInterests(
            tx,
            inArray(
              employees.orgUnitId,
              departments.map(({ id }) => id)
            )
          );
        },
        { isolationLevel: "repeatable read", accessMode: "read only" }
      );
    },
    async listRoles(username: string): Promise<CapabilityMobilityRole[]> {
      return database.transaction(
        async (tx) => roleCatalogue(tx, (await actorFrom(tx, username)).employeeId),
        { isolationLevel: "repeatable read", accessMode: "read only" }
      );
    },
  };
}
