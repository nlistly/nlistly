import {
  currentOperationalScope,
  operationalUnitPredicate,
  operationalTeamPredicate,
  operationalTransaction,
} from "../scope/operationalScope.js";
import { and, asc, count, eq, getTableColumns, inArray, sql } from "drizzle-orm";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";
import type {
  InterviewQuestion,
  InterviewQuestionInput,
  InterviewType,
  LocationHoursInput,
  LocationInput,
  PanelRequirementInput,
  RoleInput,
  RarStatusStage,
  RoomInput,
  StatusInput,
  TeamInput,
} from "@nlistly/shared";
import {
  auditEvents,
  capabilityAssignmentExceptions,
  capabilityMobilityInterests,
  competencies,
  disciplines,
  employees,
  employeeRoleHistory,
  employeeTeamHistory,
  interviewPanelRequirements,
  interviewQuestionAnswers,
  interviewQuestionRoles,
  interviewQuestionSnapshot,
  interviewQuestions,
  interviewTypes,
  interviews,
  locations,
  locationRooms,
  orgUnits,
  payBands,
  rarStatuses,
  rars,
  roles,
  teams,
} from "../schema.js";
import { db as productionDb } from "../index.js";
import { enrichFrameworkSnapshots } from "../capability/capabilitySnapshotCodes.js";
import { hasPermission } from "@nlistly/shared";
import {
  assignmentActor,
  assignmentConflict,
  invalidateAssignmentExceptions,
} from "../capability/capabilityExceptions.js";
import { CapabilityError } from "../../features/capability/capabilityError.js";
import {
  createRoleClassificationStore,
  type RoleClassificationStore,
} from "./roleClassification.js";
import type { AnalyticsBenchmarkSetting, CapabilityBenchmarkConfiguration } from "@nlistly/shared";
import { competencyFrameworkVersions, roleCapabilitySettings } from "../schema.js";
import {
  ensureRoleCapabilitySettings,
  mergeRoleCapabilitySettings,
  readRoleCapability,
} from "../capability/roleCapabilitySettings.js";
import {
  inputObject,
  invalidInput,
  positiveInteger,
} from "../../features/capability/capabilityInput.js";

type BenchmarkTransaction = Parameters<Parameters<typeof productionDb.transaction>[0]>[0];
export type CapabilityBenchmarkStore = ReturnType<typeof createCapabilityBenchmarkStore>;
/** Separate role configuration command, not another role CRUD authority. */
export function createCapabilityBenchmarkStore(database: typeof productionDb = productionDb) {
  async function authorise(tx: BenchmarkTransaction, username: string) {
    const actor = await assignmentActor(tx, username);
    if (!hasPermission(actor.securityRole, "manage:settings"))
      throw new CapabilityError(403, "settings_access_denied", "Settings administration required");
    return actor;
  }
  async function configuration(
    tx: BenchmarkTransaction,
    id: number
  ): Promise<CapabilityBenchmarkConfiguration> {
    const role = await readRoleCapability(tx, id);
    if (!role) throw new CapabilityError(404, "not_found", "Record not found");
    const rows = await tx
      .select()
      .from(competencyFrameworkVersions)
      .where(eq(competencyFrameworkVersions.competencyId, role.competencyId))
      .orderBy(asc(competencyFrameworkVersions.revision));
    const visible = rows.filter(
      (row) =>
        row.state === "published" ||
        (row.id === role.analyticsBenchmarkFrameworkVersionId && row.state !== "draft")
    );
    const snapshots = await enrichFrameworkSnapshots(
      tx,
      visible.map((row) => row.snapshot)
    );
    const byFramework = new Map(visible.map((row, index) => [row.id, snapshots[index]!]));
    const project = (row: typeof competencyFrameworkVersions.$inferSelect) => ({
      id: row.id,
      competencyId: row.competencyId,
      revision: row.revision,
      state: row.state,
      snapshot: byFramework.get(row.id)!,
      version: row.version,
      publishedAt: row.publishedAt?.toISOString() ?? null,
    });
    const framework = rows.find(
      (r) => r.id === role.analyticsBenchmarkFrameworkVersionId && r.state !== "draft"
    );
    const base = {
      roleId: id,
      competencyId: role.competencyId,
      version: role.analyticsBenchmarkRevision,
      settings: role.analyticsBenchmarkSettings,
      availablePublished: rows.filter((r) => r.state === "published").map(project),
    };
    return framework
      ? { ...base, state: "configured", framework: project(framework) }
      : { ...base, state: "not_configured", framework: null };
  }
  return {
    async getBenchmark(id: number, username: string) {
      return database.transaction(
        async (tx) => {
          await authorise(tx, username);
          return configuration(tx, id);
        },
        { isolationLevel: "repeatable read", accessMode: "read only" }
      );
    },
    async updateBenchmark(id: number, value: unknown, username: string) {
      const body = inputObject(value, ["frameworkVersionId", "settings", "version"]);
      const frameworkId =
        body.frameworkVersionId === null ? null : positiveInteger(body.frameworkVersionId);
      const version = positiveInteger(body.version);
      if (!Array.isArray(body.settings)) return invalidInput();
      const settings: AnalyticsBenchmarkSetting[] = body.settings.map((value: unknown) => {
        const row = inputObject(value, ["criterionId", "critical", "desiredDepth"]);
        if (row.critical !== null && typeof row.critical !== "boolean") return invalidInput();
        return {
          criterionId: positiveInteger(row.criterionId),
          critical: row.critical,
          desiredDepth: row.desiredDepth === null ? null : positiveInteger(row.desiredDepth),
        };
      });
      if (
        new Set(settings.map((s) => s.criterionId)).size !== settings.length ||
        (frameworkId === null && settings.length)
      )
        return invalidInput();
      return operationalTransaction(
        database,
        username,
        "manage:settings",
        async (tx) => {
          const initial = await authorise(tx, username);
          await tx
            .select({ id: employees.id })
            .from(employees)
            .where(eq(employees.id, initial.employeeId))
            .for("update");
          const actor = await authorise(tx, username);
          if (actor.employeeId !== initial.employeeId)
            throw assignmentConflict("routing_changed", "Identity changed; refresh and retry");
          const before = await readRoleCapability(tx, id);
          if (!before) throw new CapabilityError(404, "not_found", "Record not found");
          const [scope] = await tx
            .select()
            .from(competencies)
            .where(eq(competencies.id, before.competencyId));
          if (!scope)
            throw assignmentConflict("routing_changed", "Requirement changed; refresh and retry");
          await tx
            .select({ id: disciplines.id })
            .from(disciplines)
            .where(eq(disciplines.id, scope.disciplineId))
            .for("update");
          const [competency] = await tx
            .select()
            .from(competencies)
            .where(eq(competencies.id, scope.id))
            .for("update");
          const role = await readRoleCapability(tx, id, true);
          if (
            !role ||
            role.competencyId !== before.competencyId ||
            role.competencyRequirementRevision !== before.competencyRequirementRevision ||
            competency?.disciplineId !== scope.disciplineId
          )
            throw assignmentConflict("routing_changed", "Requirement changed; refresh and retry");
          if (role.analyticsBenchmarkRevision !== version)
            throw assignmentConflict("stale_version", "Benchmark changed; refresh and compare");
          if (frameworkId !== null) {
            const [framework] = await tx
              .select()
              .from(competencyFrameworkVersions)
              .where(eq(competencyFrameworkVersions.id, frameworkId))
              .for("update");
            if (
              !framework ||
              framework.competencyId !== role.competencyId ||
              (framework.state !== "published" &&
                !(
                  framework.state === "retired" &&
                  framework.id === role.analyticsBenchmarkFrameworkVersionId
                ))
            )
              throw assignmentConflict(
                "benchmark_unavailable",
                "Select a published framework for the exact role qualification"
              );
            if (
              settings.some(
                (s) => !framework.snapshot.criteria.some((c) => c.criterionId === s.criterionId)
              )
            )
              return invalidInput();
          }
          await ensureRoleCapabilitySettings(tx, id);
          await tx
            .update(roleCapabilitySettings)
            .set({
              analyticsBenchmarkFrameworkVersionId: frameworkId,
              analyticsBenchmarkSettings: settings,
              analyticsBenchmarkRevision: version + 1,
            })
            .where(eq(roleCapabilitySettings.roleId, id));
          await tx.insert(auditEvents).values({
            entityType: "role",
            entityId: id,
            action: "analytics_benchmark_updated",
            changedBy: username,
            changedByEmployeeId: currentOperationalScope()!.actorEmployeeId,
            details: {
              before: {
                frameworkVersionId: role.analyticsBenchmarkFrameworkVersionId,
                settings: role.analyticsBenchmarkSettings,
                version,
              },
              after: { frameworkVersionId: frameworkId, settings, version: version + 1 },
            },
          });
          return configuration(tx, id);
        },
        { isolationLevel: "read committed" }
      );
    },
  };
}

export type RoomResult =
  { status: "ok"; room: unknown } | { status: "not_found" | "no_location" | "duplicate" };

export type RoomRemovalResult =
  { status: "ok" } | { status: "not_found" } | { status: "in_use"; interviewCount: number };

export type PanelRequirementResult =
  { status: "ok"; requirement: unknown } | { status: "not_found" | "no_type" | "duplicate" };

export type AdminStore = RoleClassificationStore & {
  list: () => Promise<unknown>;
  createRole: (input: RoleInput, username: string) => Promise<unknown>;
  updateRole: (id: number, input: RoleInput, username: string) => Promise<unknown | undefined>;
  removeRole: (id: number, username: string) => Promise<boolean>;
  createLocation: (input: LocationInput, username: string) => Promise<unknown>;
  updateLocation: (
    id: number,
    input: LocationInput,
    username: string
  ) => Promise<unknown | undefined>;
  removeLocation: (id: number, username: string) => Promise<boolean>;
  /** Separate from renaming so a name change cannot reset business hours. */
  setLocationHours: (
    id: number,
    hours: LocationHoursInput,
    username: string
  ) => Promise<unknown | undefined>;
  createStatus: (input: StatusInput, username: string) => Promise<unknown>;
  updateStatus: (id: number, input: StatusInput, username: string) => Promise<unknown | undefined>;
  removeStatus: (id: number, username: string) => Promise<boolean>;
  createTeam: (input: TeamInput, username: string) => Promise<unknown>;
  updateTeam: (id: number, input: TeamInput, username: string) => Promise<unknown | undefined>;
  removeTeam: (id: number, username: string) => Promise<boolean>;
  createQuestion: (input: InterviewQuestionInput, username: string) => Promise<unknown>;
  updateQuestion: (id: number, input: InterviewQuestionInput, username: string) => Promise<unknown>;
  removeQuestion: (id: number, username: string) => Promise<boolean>;
  setInterviewTypeDuration: (
    id: number,
    durationMinutes: number,
    username: string
  ) => Promise<unknown | undefined>;
  createRoom: (locationId: number, input: RoomInput, username: string) => Promise<RoomResult>;
  /** Renaming cannot move a room between locations. */
  updateRoom: (id: number, input: RoomInput, username: string) => Promise<RoomResult>;
  removeRoom: (id: number, username: string) => Promise<RoomRemovalResult>;
  createPanelRequirement: (
    interviewTypeId: number,
    input: PanelRequirementInput,
    username: string
  ) => Promise<PanelRequirementResult>;
  updatePanelRequirement: (
    id: number,
    input: PanelRequirementInput,
    username: string
  ) => Promise<PanelRequirementResult>;
  removePanelRequirement: (id: number, username: string) => Promise<boolean>;
  /** Disabling prevents new adoption without deleting question history. */
  setQuestionActive: (
    id: number,
    active: boolean,
    username: string
  ) => Promise<unknown | undefined>;
  reorderQuestions: (orderedIds: number[], username: string) => Promise<boolean>;
};

export function createAdminStore(db: typeof productionDb = productionDb): AdminStore {
  function referenceViolation(error: unknown): boolean {
    if (!error || typeof error !== "object") return false;
    const failure = error as { code?: string; cause?: unknown };
    return (
      failure.code === "23503" ||
      failure.code === "23001" ||
      (failure.cause !== undefined && failure.cause !== error && referenceViolation(failure.cause))
    );
  }
  async function audit(
    entityType: string,
    entityId: number,
    action: string,
    username: string,
    details: unknown,
    connection: Pick<typeof db, "insert"> = db
  ) {
    await connection.insert(auditEvents).values({
      entityType,
      entityId,
      action,
      changedBy: username,
      changedByEmployeeId: currentOperationalScope()!.actorEmployeeId,
      details,
    });
  }

  type Reference = { table: PgTable; column: AnyPgColumn; singular: string; plural: string };
  const reference = (
    table: PgTable,
    column: AnyPgColumn,
    singular: string,
    plural = `${singular}s`
  ): Reference => ({ table, column, singular, plural });
  /** Lock fresh authority before lookups. READ COMMITTED and restrictive FKs protect current and historical references across lock waits. */
  async function removeLookup(
    table: typeof roles | typeof teams | typeof locations | typeof rarStatuses,
    entityType: string,
    label: string,
    id: number,
    username: string,
    references: Reference[]
  ) {
    return operationalTransaction(
      db,
      username,
      "manage:settings",
      async (tx) => {
        const [existing] = await tx.select().from(table).where(eq(table.id, id)).for("update");
        if (!existing) return false;
        for (const ref of references) {
          const usage = await tx
            .select({ reference: ref.column })
            .from(ref.table)
            .where(eq(ref.column, id))
            .for("update");
          if (usage.length)
            throw new CapabilityError(
              409,
              "lookup_in_use",
              `This ${label} cannot be deleted while referenced by ${usage.length} ${usage.length === 1 ? ref.singular : ref.plural}.`
            );
        }
        const auditBefore =
          table === roles
            ? mergeRoleCapabilitySettings(
                existing as typeof roles.$inferSelect,
                (
                  await tx
                    .select()
                    .from(roleCapabilitySettings)
                    .where(eq(roleCapabilitySettings.roleId, id))
                    .for("update")
                )[0]
              )
            : existing;
        if (table === roles)
          await tx.delete(roleCapabilitySettings).where(eq(roleCapabilitySettings.roleId, id));
        await tx.delete(table).where(eq(table.id, id));
        await tx.insert(auditEvents).values({
          entityType,
          entityId: id,
          action: "deleted",
          changedBy: username,
          changedByEmployeeId: currentOperationalScope()!.actorEmployeeId,
          details: auditBefore,
        });
        return true;
      },
      { isolationLevel: "read committed" }
    ).catch((error) => {
      // Translate only after rollback; a PostgreSQL constraint error aborts
      // the transaction and must never be swallowed inside its callback.
      if (referenceViolation(error))
        throw new CapabilityError(
          409,
          "lookup_in_use",
          `This ${label} cannot be deleted while referenced.`
        );
      throw error;
    });
  }

  async function validateQuestionRoles(connection: Pick<typeof db, "select">, roleIds: number[]) {
    for (const id of [...new Set(roleIds)].sort((a, b) => a - b)) {
      const [role] = await connection
        .select({ id: roles.id })
        .from(roles)
        .where(eq(roles.id, id))
        .for("share");
      if (!role) throw new CapabilityError(400, "invalid_role", "Select an existing role");
    }
  }

  async function interviewTypeIdFor(
    name: string,
    connection: Pick<typeof db, "select"> = db
  ): Promise<number> {
    const [row] = await connection
      .select({ id: interviewTypes.id })
      .from(interviewTypes)
      .where(eq(interviewTypes.name, name));
    if (!row) throw new Error(`Unknown interview type: ${name}`);
    return row.id;
  }

  async function interviewTypeNameFor(
    id: number,
    connection: Pick<typeof db, "select"> = db
  ): Promise<InterviewType> {
    const [row] = await connection
      .select({ name: interviewTypes.name })
      .from(interviewTypes)
      .where(eq(interviewTypes.id, id));
    return (row?.name ?? "technical") as InterviewType;
  }

  async function panelRequirementById(id: number, connection: Pick<typeof db, "select">) {
    const [row] = await connection
      .select({
        id: interviewPanelRequirements.id,
        roleId: interviewPanelRequirements.roleId,
        roleName: roles.name,
        minCount: interviewPanelRequirements.minCount,
      })
      .from(interviewPanelRequirements)
      .leftJoin(roles, eq(roles.id, interviewPanelRequirements.roleId))
      .where(eq(interviewPanelRequirements.id, id));
    return row ? [row] : [];
  }

  function projectQuestion(
    question: typeof interviewQuestions.$inferSelect & { orgUnitName?: string | null },
    roleIds: number[],
    nameById: ReadonlyMap<number, string>,
    interviewType: InterviewType
  ): InterviewQuestion {
    // Active state is written separately through setQuestionActive.
    return {
      id: question.id,
      question: question.question,
      orgUnitId: question.orgUnitId,
      ...(question.orgUnitName ? { orgUnitName: question.orgUnitName } : {}),
      interviewType,
      expectedAnswer: question.expectedAnswer,
      appliesToAllRoles: question.appliesToAllRoles,
      weight: question.weight,
      roleIds,
      roleNames: roleIds.map((id) => nameById.get(id) ?? ""),
      sortOrder: question.sortOrder,
      active: question.active,
    };
  }

  async function questionWithRoles(
    question: typeof interviewQuestions.$inferSelect & { orgUnitName?: string | null },
    linkRows: Array<{ roleId: number }>,
    connection: Pick<typeof db, "select"> = db
  ): Promise<InterviewQuestion> {
    const roleIds = linkRows.map((link) => link.roleId);
    const roleRows =
      roleIds.length > 0
        ? await connection.select().from(roles).where(inArray(roles.id, roleIds))
        : [];
    return projectQuestion(
      question,
      roleIds,
      new Map(roleRows.map((role) => [role.id, role.name])),
      await interviewTypeNameFor(question.interviewTypeId, connection)
    );
  }

  // Keep the existing classification transactions/guards as savepoints inside
  // fresh AdminStore authority; never forward the global pool into this action.
  function classificationWrite<T>(
    username: string,
    action: (store: RoleClassificationStore) => Promise<T>
  ) {
    return operationalTransaction(db, username, "manage:settings", (tx) =>
      action(createRoleClassificationStore(tx as typeof db))
    );
  }

  return {
    ...createRoleClassificationStore(db),
    createPayBand: (input, username) =>
      classificationWrite(username, (store) => store.createPayBand(input, username)),
    updatePayBand: (id, input, username) =>
      classificationWrite(username, (store) => store.updatePayBand(id, input, username)),
    removePayBand: (id, username) =>
      classificationWrite(username, (store) => store.removePayBand(id, username)),
    createDiscipline: (input, username) =>
      classificationWrite(username, (store) => store.createDiscipline(input, username)),
    updateDiscipline: (id, input, username) =>
      classificationWrite(username, (store) => store.updateDiscipline(id, input, username)),
    removeDiscipline: (id, username) =>
      classificationWrite(username, (store) => store.removeDiscipline(id, username)),
    createCompetency: (input, username) =>
      classificationWrite(username, (store) => store.createCompetency(input, username)),
    updateCompetency: (id, input, username) =>
      classificationWrite(username, (store) => store.updateCompetency(id, input, username)),
    removeCompetency: (id, username) =>
      classificationWrite(username, (store) => store.removeCompetency(id, username)),
    async list() {
      const [
        roleRows,
        locationRows,
        statusRows,
        teamRows,
        questionRows,
        questionRoleRows,
        typeRows,
        roomRows,
        requirementRows,
        disciplineRows,
        competencyRows,
        payBandRows,
        settingsRows,
      ] = await Promise.all([
        db.select().from(roles).orderBy(asc(roles.name)),
        db.select().from(locations).orderBy(asc(locations.name)),
        db
          .select({
            id: rarStatuses.id,
            name: rarStatuses.name,
            color: rarStatuses.color,
            sortOrder: rarStatuses.sortOrder,
            stage: rarStatuses.stage,
          })
          .from(rarStatuses)
          .orderBy(asc(rarStatuses.sortOrder)),
        db
          .select({ ...getTableColumns(teams), orgUnitName: orgUnits.name })
          .from(teams)
          .leftJoin(orgUnits, eq(teams.orgUnitId, orgUnits.id))
          .where(operationalTeamPredicate())
          .orderBy(asc(teams.name)),
        db
          .select({ ...getTableColumns(interviewQuestions), orgUnitName: orgUnits.name })
          .from(interviewQuestions)
          .leftJoin(orgUnits, eq(interviewQuestions.orgUnitId, orgUnits.id))
          .where(operationalUnitPredicate(interviewQuestions.orgUnitId))
          .orderBy(asc(interviewQuestions.sortOrder), asc(interviewQuestions.id)),
        db
          .select()
          .from(interviewQuestionRoles)
          .where(
            sql`exists (select 1 from interview_questions osq where osq.id = ${interviewQuestionRoles.questionId} and ${operationalUnitPredicate(sql`osq."orgUnitId"`)})`
          ),
        db.select().from(interviewTypes).orderBy(asc(interviewTypes.name)),
        db.select().from(locationRooms).orderBy(asc(locationRooms.name)),
        db
          .select({
            id: interviewPanelRequirements.id,
            interviewTypeId: interviewPanelRequirements.interviewTypeId,
            roleId: interviewPanelRequirements.roleId,
            roleName: roles.name,
            minCount: interviewPanelRequirements.minCount,
          })
          .from(interviewPanelRequirements)
          .leftJoin(roles, eq(roles.id, interviewPanelRequirements.roleId))
          .orderBy(asc(interviewPanelRequirements.roleId)),
        db.select().from(disciplines).orderBy(asc(disciplines.name)),
        db.select().from(competencies).orderBy(asc(competencies.name)),
        db.select().from(payBands).orderBy(asc(payBands.name)),
        db.select().from(roleCapabilitySettings),
      ]);
      const disciplineById = new Map(disciplineRows.map((d) => [d.id, d]));
      const competencyById = new Map(competencyRows.map((c) => [c.id, c]));
      const payBandById = new Map(payBandRows.map((b) => [b.id, b]));
      const roleNameById = new Map(roleRows.map((role) => [role.id, role.name]));
      const typeNameById = new Map(typeRows.map((type) => [type.id, type.name as InterviewType]));
      const roleIdsByQuestion = new Map<number, number[]>();
      for (const link of questionRoleRows) {
        const ids = roleIdsByQuestion.get(link.questionId) ?? [];
        ids.push(link.roleId);
        roleIdsByQuestion.set(link.questionId, ids);
      }
      return {
        roles: roleRows.map((role) => {
          const competency = competencyById.get(role.competencyId);
          const discipline = competency ? disciplineById.get(competency.disciplineId) : undefined;
          return {
            ...mergeRoleCapabilitySettings(
              role,
              settingsRows.find((settings) => settings.roleId === role.id)
            ),
            payBandName: payBandById.get(role.payBandId)?.name ?? null,
            competencyName: competency?.name ?? null,
            disciplineId: discipline?.id ?? null,
            disciplineName: discipline?.name ?? null,
          };
        }),
        disciplines: disciplineRows,
        payBands: payBandRows,
        competencies: competencyRows.map((c) => ({
          ...c,
          disciplineName: disciplineById.get(c.disciplineId)?.name ?? null,
        })),
        locations: locationRows.map((location) => ({
          ...location,
          rooms: roomRows
            .filter((room) => room.locationId === location.id)
            .map(({ id, name }) => ({ id, name })),
        })),
        statuses: statusRows.map((s) => ({
          id: s.id,
          name: s.name,
          color: s.color,
          sortOrder: s.sortOrder,
          stage: s.stage as RarStatusStage,
        })),
        teams: teamRows,
        interviewTypes: typeRows.map((t) => ({
          id: t.id,
          name: t.name,
          durationMinutes: t.durationMinutes,
          panelRequirements: requirementRows
            .filter((requirement) => requirement.interviewTypeId === t.id)
            .map(({ id, roleId, roleName, minCount }) => ({ id, roleId, roleName, minCount })),
        })),
        // Both lookups are already part of this scoped read; do not reread them per question.
        questions: questionRows.map((question) =>
          projectQuestion(
            question,
            roleIdsByQuestion.get(question.id) ?? [],
            roleNameById,
            typeNameById.get(question.interviewTypeId) ?? "technical"
          )
        ),
      };
    },
    async createRole(input, username) {
      return operationalTransaction(db, username, "manage:settings", async (db) => {
        const [result] = await db.insert(roles).values(input).returning({ id: roles.id });
        const id = result.id;
        await ensureRoleCapabilitySettings(db, id);
        await audit("role", id, "created", username, input, db);
        const role = await readRoleCapability(db, id);
        return role;
      });
    },
    async updateRole(id, input, username) {
      return operationalTransaction(
        db,
        username,
        "manage:settings",
        async (tx) => {
          const initial = await assignmentActor(tx, username);
          // Lock every affected subject before qualification/role locks.
          const bindings = await tx
            .select({ employeeId: capabilityAssignmentExceptions.employeeId })
            .from(capabilityAssignmentExceptions)
            .where(
              and(
                eq(capabilityAssignmentExceptions.targetRoleId, id),
                inArray(capabilityAssignmentExceptions.state, ["pending", "approved"])
              )
            );
          const employeeIds = [
            ...new Set([initial.employeeId, ...bindings.map((row) => row.employeeId)]),
          ].sort((a, b) => a - b);
          await tx
            .select()
            .from(employees)
            .where(inArray(employees.id, employeeIds))
            .orderBy(asc(employees.id))
            .for("update");
          const actor = await assignmentActor(tx, username);
          if (
            actor.employeeId !== initial.employeeId ||
            !hasPermission(actor.securityRole, "manage:settings")
          )
            throw new CapabilityError(
              403,
              "settings_access_denied",
              "Settings administration required"
            );
          const before = await readRoleCapability(tx, id);
          if (!before) return undefined;
          const ids = [...new Set([before.competencyId, input.competencyId])].sort((a, b) => a - b);
          const scope = await tx.select().from(competencies).where(inArray(competencies.id, ids));
          const disciplineIds = [...new Set(scope.map((c) => c.disciplineId))].sort(
            (a, b) => a - b
          );
          if (disciplineIds.length)
            await tx
              .select()
              .from(disciplines)
              .where(inArray(disciplines.id, disciplineIds))
              .orderBy(asc(disciplines.id))
              .for("update");
          const locked = await tx
            .select()
            .from(competencies)
            .where(inArray(competencies.id, ids))
            .orderBy(asc(competencies.id))
            .for("update");
          const existing = await readRoleCapability(tx, id, true);
          if (
            !existing ||
            existing.competencyId !== before.competencyId ||
            existing.competencyRequirementRevision !== before.competencyRequirementRevision ||
            locked.some((c) => c.disciplineId !== scope.find((s) => s.id === c.id)?.disciplineId)
          )
            throw assignmentConflict("routing_changed", "Requirement changed; refresh and retry");
          if (!locked.some((c) => c.id === input.competencyId))
            throw assignmentConflict("competency_not_found", "Select an existing competency");
          const changed = existing.competencyId !== input.competencyId;
          if (changed) {
            const current = await tx
              .select({ employeeId: capabilityAssignmentExceptions.employeeId })
              .from(capabilityAssignmentExceptions)
              .where(
                and(
                  eq(capabilityAssignmentExceptions.targetRoleId, id),
                  inArray(capabilityAssignmentExceptions.state, ["pending", "approved"])
                )
              );
            if (current.some((row) => !employeeIds.includes(row.employeeId)))
              throw assignmentConflict(
                "routing_changed",
                "Exception scope changed; refresh and retry"
              );
          }
          await ensureRoleCapabilitySettings(tx, id);
          await tx
            .update(roles)
            .set({
              name: input.name,
              title: input.title,
              competencyId: input.competencyId,
              payBandId: input.payBandId,
            })
            .where(eq(roles.id, id));
          if (changed)
            await tx
              .update(roleCapabilitySettings)
              .set({
                competencyRequirementRevision: existing.competencyRequirementRevision + 1,
                analyticsBenchmarkFrameworkVersionId: null,
                analyticsBenchmarkSettings: [],
                analyticsBenchmarkRevision: existing.analyticsBenchmarkRevision + 1,
              })
              .where(eq(roleCapabilitySettings.roleId, id));
          if (changed)
            await invalidateAssignmentExceptions(
              tx,
              eq(capabilityAssignmentExceptions.targetRoleId, id),
              username,
              "requirement_changed"
            );
          const updated = await readRoleCapability(tx, id);
          await tx.insert(auditEvents).values({
            entityType: "role",
            entityId: id,
            action: "updated",
            changedBy: username,
            changedByEmployeeId: currentOperationalScope()!.actorEmployeeId,
            details: { before: existing, after: updated },
          });
          return updated;
        },
        { isolationLevel: "read committed" }
      );
    },
    async removeRole(id, username) {
      return removeLookup(roles, "role", "role", id, username, [
        reference(employees, employees.roleId, "employee"),
        reference(rars, rars.roleId, "RAR", "RARs"),
        reference(employeeRoleHistory, employeeRoleHistory.roleId, "role history record"),
        reference(interviewQuestionRoles, interviewQuestionRoles.roleId, "interview question link"),
        reference(
          interviewPanelRequirements,
          interviewPanelRequirements.roleId,
          "panel requirement"
        ),
        reference(
          capabilityAssignmentExceptions,
          capabilityAssignmentExceptions.startingRoleId,
          "assignment exception"
        ),
        reference(
          capabilityAssignmentExceptions,
          capabilityAssignmentExceptions.targetRoleId,
          "assignment exception"
        ),
        reference(
          capabilityMobilityInterests,
          capabilityMobilityInterests.roleId,
          "mobility interest"
        ),
      ]);
    },
    async createLocation(input, username) {
      return operationalTransaction(db, username, "manage:settings", async (db) => {
        const [result] = await db.insert(locations).values(input).returning({ id: locations.id });
        const id = result.id;
        await audit("location", id, "created", username, input, db);
        const [location] = await db.select().from(locations).where(eq(locations.id, id));
        return location;
      });
    },
    async updateLocation(id, input, username) {
      return operationalTransaction(db, username, "manage:settings", async (tx) => {
        const [existing] = await tx.select().from(locations).where(eq(locations.id, id));
        if (!existing) return undefined;
        await tx.update(locations).set(input).where(eq(locations.id, id));
        await audit("location", id, "updated", username, { before: existing, after: input }, tx);
        const [updated] = await tx.select().from(locations).where(eq(locations.id, id));
        return updated;
      });
    },
    async setLocationHours(id, hours, username) {
      return operationalTransaction(db, username, "manage:settings", async (db) => {
        const [existing] = await db.select().from(locations).where(eq(locations.id, id));
        if (!existing) return undefined;
        await db.update(locations).set(hours).where(eq(locations.id, id));
        await audit(
          "location",
          id,
          "hours_changed",
          username,
          {
            before: {
              timeZone: existing.timeZone,
              opensAt: existing.opensAt,
              closesAt: existing.closesAt,
            },
            after: hours,
          },
          db
        );
        const [updated] = await db.select().from(locations).where(eq(locations.id, id));
        return updated;
      });
    },
    async setInterviewTypeDuration(id, durationMinutes, username) {
      return operationalTransaction(db, username, "manage:settings", async (db) => {
        const [existing] = await db.select().from(interviewTypes).where(eq(interviewTypes.id, id));
        if (!existing) return undefined;
        await db.update(interviewTypes).set({ durationMinutes }).where(eq(interviewTypes.id, id));
        await audit(
          "interview_type",
          id,
          "duration_changed",
          username,
          {
            name: existing.name,
            before: existing.durationMinutes,
            after: durationMinutes,
          },
          db
        );
        const [updated] = await db.select().from(interviewTypes).where(eq(interviewTypes.id, id));
        return updated;
      });
    },
    async createRoom(locationId, input, username) {
      return operationalTransaction(db, username, "manage:settings", async (db) => {
        const [location] = await db
          .select({ id: locations.id })
          .from(locations)
          .where(eq(locations.id, locationId));
        if (!location) return { status: "no_location" };
        const [clash] = await db
          .select({ id: locationRooms.id })
          .from(locationRooms)
          .where(and(eq(locationRooms.locationId, locationId), eq(locationRooms.name, input.name)));
        if (clash) return { status: "duplicate" };
        const [result] = await db
          .insert(locationRooms)
          .values({ locationId, name: input.name })
          .returning({ id: locationRooms.id });
        const id = result.id;
        await audit("location_room", id, "created", username, { locationId, name: input.name }, db);
        const [room] = await db.select().from(locationRooms).where(eq(locationRooms.id, id));
        return { status: "ok", room };
      });
    },
    async updateRoom(id, input, username) {
      return operationalTransaction(db, username, "manage:settings", async (db) => {
        const [existing] = await db.select().from(locationRooms).where(eq(locationRooms.id, id));
        if (!existing) return { status: "not_found" };
        const [clash] = await db
          .select({ id: locationRooms.id })
          .from(locationRooms)
          .where(
            and(
              eq(locationRooms.locationId, existing.locationId),
              eq(locationRooms.name, input.name)
            )
          );
        if (clash && clash.id !== id) return { status: "duplicate" };
        await db.update(locationRooms).set({ name: input.name }).where(eq(locationRooms.id, id));
        await audit(
          "location_room",
          id,
          "updated",
          username,
          { before: existing.name, after: input.name },
          db
        );
        const [room] = await db.select().from(locationRooms).where(eq(locationRooms.id, id));
        return { status: "ok", room };
      });
    },
    async removeRoom(id, username) {
      return operationalTransaction(db, username, "manage:settings", async (db) => {
        const [existing] = await db.select().from(locationRooms).where(eq(locationRooms.id, id));
        if (!existing) return { status: "not_found" };
        const [usage] = await db
          .select({ n: count() })
          .from(interviews)
          .where(eq(interviews.roomId, id));
        if (usage.n > 0) return { status: "in_use", interviewCount: usage.n };
        await db.delete(locationRooms).where(eq(locationRooms.id, id));
        await audit("location_room", id, "deleted", username, existing, db);
        return { status: "ok" };
      });
    },
    async createPanelRequirement(interviewTypeId, input, username) {
      return operationalTransaction(db, username, "manage:settings", async (db) => {
        const [type] = await db
          .select({ id: interviewTypes.id })
          .from(interviewTypes)
          .where(eq(interviewTypes.id, interviewTypeId));
        if (!type) return { status: "no_type" };
        await validateQuestionRoles(db, [input.roleId]);
        const [clash] = await db
          .select({ id: interviewPanelRequirements.id })
          .from(interviewPanelRequirements)
          .where(
            and(
              eq(interviewPanelRequirements.interviewTypeId, interviewTypeId),
              eq(interviewPanelRequirements.roleId, input.roleId)
            )
          );
        if (clash) return { status: "duplicate" };
        const [result] = await db
          .insert(interviewPanelRequirements)
          .values({ ...input, interviewTypeId })
          .returning({ id: interviewPanelRequirements.id });
        const id = result.id;
        await audit(
          "interview_panel_requirement",
          id,
          "created",
          username,
          { interviewTypeId, ...input },
          db
        );
        const [requirement] = await panelRequirementById(id, db);
        return { status: "ok", requirement };
      });
    },
    async updatePanelRequirement(id, input, username) {
      return operationalTransaction(db, username, "manage:settings", async (db) => {
        const [existing] = await db
          .select()
          .from(interviewPanelRequirements)
          .where(eq(interviewPanelRequirements.id, id));
        if (!existing) return { status: "not_found" };
        await validateQuestionRoles(db, [input.roleId]);
        const [clash] = await db
          .select({ id: interviewPanelRequirements.id })
          .from(interviewPanelRequirements)
          .where(
            and(
              eq(interviewPanelRequirements.interviewTypeId, existing.interviewTypeId),
              eq(interviewPanelRequirements.roleId, input.roleId)
            )
          );
        if (clash && clash.id !== id) return { status: "duplicate" };
        await db
          .update(interviewPanelRequirements)
          .set(input)
          .where(eq(interviewPanelRequirements.id, id));
        await audit(
          "interview_panel_requirement",
          id,
          "updated",
          username,
          { before: existing, after: input },
          db
        );
        const [requirement] = await panelRequirementById(id, db);
        return { status: "ok", requirement };
      });
    },
    async removePanelRequirement(id, username) {
      return operationalTransaction(db, username, "manage:settings", async (db) => {
        const [existing] = await db
          .select()
          .from(interviewPanelRequirements)
          .where(eq(interviewPanelRequirements.id, id));
        if (!existing) return false;
        await db.delete(interviewPanelRequirements).where(eq(interviewPanelRequirements.id, id));
        await audit("interview_panel_requirement", id, "deleted", username, existing, db);
        return true;
      });
    },
    async removeLocation(id, username) {
      return removeLookup(locations, "location", "location", id, username, [
        reference(employees, employees.locationId, "employee"),
        reference(rars, rars.locationId, "RAR", "RARs"),
        reference(locationRooms, locationRooms.locationId, "room"),
      ]);
    },
    async createStatus(input, username) {
      return operationalTransaction(db, username, "manage:settings", async (db) => {
        const [result] = await db
          .insert(rarStatuses)
          .values(input)
          .returning({ id: rarStatuses.id });
        const id = result.id;
        await audit("rar_status", id, "created", username, input, db);
        const [status] = await db.select().from(rarStatuses).where(eq(rarStatuses.id, id));
        return status;
      });
    },
    async updateStatus(id, input, username) {
      return operationalTransaction(db, username, "manage:settings", async (db) => {
        const [existing] = await db.select().from(rarStatuses).where(eq(rarStatuses.id, id));
        if (!existing) return undefined;
        await db.update(rarStatuses).set(input).where(eq(rarStatuses.id, id));
        await audit("rar_status", id, "updated", username, { before: existing, after: input }, db);
        const [updated] = await db.select().from(rarStatuses).where(eq(rarStatuses.id, id));
        return updated;
      });
    },
    async removeStatus(id, username) {
      return removeLookup(rarStatuses, "rar_status", "status", id, username, [
        reference(rars, rars.statusId, "RAR", "RARs"),
      ]);
    },
    async createTeam(input, username) {
      return operationalTransaction(db, username, "manage:settings", async (db) => {
        if (!Number.isSafeInteger(input.orgUnitId) || !input.orgUnitId)
          throw new CapabilityError(
            400,
            "team_department_required",
            "Select an explicit team department"
          );
        const [result] = await db.insert(teams).values(input).returning({ id: teams.id });
        const id = result.id;
        await audit("team", id, "created", username, input, db);
        const [team] = await db.select().from(teams).where(eq(teams.id, id));
        return team;
      });
    },
    async updateTeam(id, input, username) {
      return operationalTransaction(db, username, "manage:settings", async (db) => {
        const [existing] = await db.select().from(teams).where(eq(teams.id, id));
        if (!existing) return undefined;
        if (input.orgUnitId !== undefined && input.orgUnitId !== existing.orgUnitId) {
          const [member] = await db
            .select({ id: employees.id })
            .from(employees)
            .where(eq(employees.teamId, id))
            .limit(1);
          if (member)
            throw new CapabilityError(
              409,
              "team_department_mismatch",
              "Remove or move every team member before changing the team's department"
            );
        }
        await db.update(teams).set(input).where(eq(teams.id, id));
        await audit("team", id, "updated", username, { before: existing, after: input }, db);
        const [updated] = await db.select().from(teams).where(eq(teams.id, id));
        return updated;
      });
    },
    async removeTeam(id, username) {
      return removeLookup(teams, "team", "team", id, username, [
        reference(employees, employees.teamId, "employee"),
        reference(employeeTeamHistory, employeeTeamHistory.teamId, "team history record"),
      ]);
    },
    async createQuestion(input, username) {
      return operationalTransaction(db, username, "manage:question-bank", async (db) => {
        if (!Number.isSafeInteger(input.orgUnitId) || !input.orgUnitId)
          throw new CapabilityError(
            400,
            "question_department_required",
            "Select an explicit question department"
          );
        const [unit] = await db
          .select({ id: orgUnits.id })
          .from(orgUnits)
          .where(and(eq(orgUnits.id, input.orgUnitId), operationalUnitPredicate(orgUnits.id)));
        if (!unit)
          throw new CapabilityError(
            403,
            "question_scope_denied",
            "The question department is outside your scope"
          );
        await validateQuestionRoles(db, input.roleIds);
        const [maxRow] = await db
          .select({
            next: sql<number>`coalesce(max(${interviewQuestions.sortOrder}), 0) + 1`.mapWith(
              Number
            ),
          })
          .from(interviewQuestions);
        const [result] = await db
          .insert(interviewQuestions)
          .values({
            ...(input.orgUnitId !== undefined ? { orgUnitId: input.orgUnitId } : {}),
            question: input.question,
            interviewTypeId: await interviewTypeIdFor(input.interviewType, db),
            expectedAnswer: input.expectedAnswer,
            appliesToAllRoles: input.appliesToAllRoles,
            weight: input.weight,
            sortOrder: maxRow.next,
            employeeId: currentOperationalScope()!.actorEmployeeId,
          })
          .returning({ id: interviewQuestions.id });
        const id = result.id;
        if (input.roleIds.length > 0) {
          await db
            .insert(interviewQuestionRoles)
            .values(input.roleIds.map((roleId) => ({ questionId: id, roleId })));
        }
        await audit("interview_question", id, "created", username, input, db);
        const [question] = await db
          .select()
          .from(interviewQuestions)
          .where(eq(interviewQuestions.id, id));
        if (!question) return undefined;
        const links = await db
          .select()
          .from(interviewQuestionRoles)
          .where(eq(interviewQuestionRoles.questionId, id));
        return questionWithRoles(question, links, db);
      });
    },
    async updateQuestion(id, input, username) {
      return operationalTransaction(db, username, "manage:question-bank", async (db) => {
        const [existing] = await db
          .select()
          .from(interviewQuestions)
          .where(
            and(
              eq(interviewQuestions.id, id),
              operationalUnitPredicate(interviewQuestions.orgUnitId)
            )
          );
        if (!existing) return undefined;
        await validateQuestionRoles(db, input.roleIds);
        if (input.orgUnitId !== undefined && input.orgUnitId !== existing.orgUnitId) {
          const [unit] = await db
            .select({ id: orgUnits.id })
            .from(orgUnits)
            .where(and(eq(orgUnits.id, input.orgUnitId), operationalUnitPredicate(orgUnits.id)));
          if (!unit)
            throw new CapabilityError(
              403,
              "question_scope_denied",
              "The proposed question department is outside your scope"
            );
          const [adopted] = await db
            .select({ id: interviewQuestionSnapshot.id })
            .from(interviewQuestionSnapshot)
            .where(eq(interviewQuestionSnapshot.questionId, id))
            .limit(1);
          if (adopted)
            throw new CapabilityError(
              409,
              "question_already_adopted",
              "An adopted question cannot be moved between departments"
            );
        }
        await db
          .update(interviewQuestions)
          .set({
            ...(input.orgUnitId !== undefined ? { orgUnitId: input.orgUnitId } : {}),
            question: input.question,
            interviewTypeId: await interviewTypeIdFor(input.interviewType, db),
            expectedAnswer: input.expectedAnswer,
            appliesToAllRoles: input.appliesToAllRoles,
            weight: input.weight,
          })
          .where(
            and(
              eq(interviewQuestions.id, id),
              operationalUnitPredicate(interviewQuestions.orgUnitId)
            )
          );
        await db.delete(interviewQuestionRoles).where(eq(interviewQuestionRoles.questionId, id));
        if (input.roleIds.length > 0) {
          await db
            .insert(interviewQuestionRoles)
            .values(input.roleIds.map((roleId) => ({ questionId: id, roleId })));
        }
        await audit(
          "interview_question",
          id,
          "updated",
          username,
          { before: existing, after: input },
          db
        );
        const [updated] = await db
          .select()
          .from(interviewQuestions)
          .where(
            and(
              eq(interviewQuestions.id, id),
              operationalUnitPredicate(interviewQuestions.orgUnitId)
            )
          );
        const links = await db
          .select()
          .from(interviewQuestionRoles)
          .where(eq(interviewQuestionRoles.questionId, id));
        return questionWithRoles(updated, links, db);
      });
    },
    async removeQuestion(id, username) {
      return operationalTransaction(db, username, "delete:questions", async (db) => {
        const [existing] = await db
          .select()
          .from(interviewQuestions)
          .where(
            and(
              eq(interviewQuestions.id, id),
              operationalUnitPredicate(interviewQuestions.orgUnitId)
            )
          )
          .for("update");
        if (!existing) return false;
        const [adopted] = await db
          .select({ id: interviewQuestionSnapshot.id })
          .from(interviewQuestionSnapshot)
          .where(eq(interviewQuestionSnapshot.questionId, id))
          .limit(1)
          .for("update");
        const [answered] = await db
          .select({ id: interviewQuestionAnswers.id })
          .from(interviewQuestionAnswers)
          .where(eq(interviewQuestionAnswers.questionId, id))
          .limit(1)
          .for("update");
        if (adopted || answered)
          throw new CapabilityError(
            409,
            "question_in_use",
            "This question has been adopted or answered. Disable it instead of deleting it."
          );
        await db.delete(interviewQuestionRoles).where(eq(interviewQuestionRoles.questionId, id));

        await db
          .delete(interviewQuestions)
          .where(
            and(
              eq(interviewQuestions.id, id),
              operationalUnitPredicate(interviewQuestions.orgUnitId)
            )
          );
        await audit("interview_question", id, "deleted", username, existing, db);
        return true;
      });
    },
    async setQuestionActive(id, active, username) {
      return operationalTransaction(db, username, "manage:question-bank", async (db) => {
        const [existing] = await db
          .select()
          .from(interviewQuestions)
          .where(
            and(
              eq(interviewQuestions.id, id),
              operationalUnitPredicate(interviewQuestions.orgUnitId)
            )
          );
        if (!existing) return undefined;
        await db
          .update(interviewQuestions)
          .set({ active })
          .where(
            and(
              eq(interviewQuestions.id, id),
              operationalUnitPredicate(interviewQuestions.orgUnitId)
            )
          );
        await audit(
          "interview_question",
          id,
          active ? "enabled" : "disabled",
          username,
          {
            question: existing.question,
            active,
          },
          db
        );
        const [updated] = await db
          .select()
          .from(interviewQuestions)
          .where(
            and(
              eq(interviewQuestions.id, id),
              operationalUnitPredicate(interviewQuestions.orgUnitId)
            )
          );
        if (!updated) return undefined;
        const links = await db
          .select()
          .from(interviewQuestionRoles)
          .where(eq(interviewQuestionRoles.questionId, id));
        return questionWithRoles(updated, links, db);
      });
    },
    async reorderQuestions(orderedIds, username) {
      // Reorder atomically so a failed write cannot leave a partially renumbered list.
      if (orderedIds.length === 0) return false;
      const seen = new Set(orderedIds);
      if (seen.size !== orderedIds.length) return false;
      return operationalTransaction(db, username, "manage:question-bank", async (tx) => {
        const visible = await tx
          .select({ id: interviewQuestions.id })
          .from(interviewQuestions)
          .where(
            and(
              inArray(interviewQuestions.id, orderedIds),
              operationalUnitPredicate(interviewQuestions.orgUnitId)
            )
          )
          .for("update");
        if (visible.length !== orderedIds.length)
          throw new CapabilityError(404, "not_found", "Question not found");
        for (let index = 0; index < orderedIds.length; index++) {
          await tx
            .update(interviewQuestions)
            .set({ sortOrder: index + 1 })
            .where(eq(interviewQuestions.id, orderedIds[index]));
        }
        await audit(
          "interview_question",
          orderedIds[0],
          "reordered",
          username,
          { order: orderedIds },
          tx
        );
        return true;
      });
    },
  };
}
