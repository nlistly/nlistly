import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { isDeepStrictEqual } from "node:util";
import {
  hasPermission,
  type FrameworkSnapshot,
  type ProficiencyLevel,
  type SecurityRole,
} from "@nlistly/shared";
import { enrichFrameworkSnapshots } from "./capabilitySnapshotCodes.js";
import { db } from "../index.js";
import {
  auditEvents,
  capabilityScaleVersions,
  capabilityCriteria,
  competencies,
  competencyFrameworkVersions,
  disciplines,
  employees,
} from "../schema.js";
import { resolveCapabilityActor } from "../../features/capability/capabilityAccess.js";
import { CapabilityError } from "../../features/capability/capabilityError.js";
import {
  criterionCode,
  inputObject,
  invalidInput,
  plainText,
  positiveInteger,
  versionBody,
} from "../../features/capability/capabilityInput.js";

type Database = typeof db;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Reader = Database | Transaction;
const notFound = () => new CapabilityError(404, "not_found", "Record not found");
function databaseNow() {
  const date = new Date();
  date.setUTCMilliseconds(0);
  return date;
}
function versionCheck(row: { version: number }, version: number) {
  if (row.version !== version)
    throw new CapabilityError(409, "stale_version", "Refresh before saving this change");
}
function draftOnly(row: { state: string }) {
  if (row.state !== "draft")
    throw new CapabilityError(
      409,
      "immutable_definition",
      "Published content is immutable; create a new draft"
    );
}
async function actorFrom(connection: Reader, username: string, lock = false) {
  return resolveCapabilityActor(username, async (name) => {
    const query = connection
      .select({
        id: employees.id,
        username: employees.namecode,
        securityRole: employees.securityRole,
        disabled: employees.disabled,
      })
      .from(employees)
      .where(eq(employees.namecode, name));
    const [row] = await (lock ? query.for("update") : query);
    return row ? { ...row, securityRole: row.securityRole as SecurityRole | null } : undefined;
  });
}
function scaleInput(value: unknown, update: boolean) {
  const body = inputObject(value, update ? ["levels", "version"] : ["levels"]);
  if (!Array.isArray(body.levels) || body.levels.length < 2) return invalidInput();
  const labels = new Set<string>();
  const levels: ProficiencyLevel[] = body.levels.map((value: unknown, index: number) => {
    const row = inputObject(value, ["rank", "label"]);
    const rank = positiveInteger(row.rank);
    const label = plainText(row.label, 200, true);
    if (rank !== index + 1 || labels.has(label.toLowerCase())) return invalidInput();
    labels.add(label.toLowerCase());
    return { rank, label };
  });
  return { levels, version: update ? positiveInteger(body.version) : 1 };
}
function databaseCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return;
  const row = error as { code?: string; cause?: unknown };
  return row.code ?? databaseCode(row.cause);
}
/** Retry the entire transaction, never a revision read from an aborted one. */
async function retryTransaction<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      if (attempt >= 4 || !["40001", "40P01"].includes(databaseCode(error) ?? "")) throw error;
    }
  }
}
const scaleProjection = (row: typeof capabilityScaleVersions.$inferSelect) => ({
  id: row.id,
  revision: row.revision,
  state: row.state,
  levels: row.levels,
  version: row.version,
  publishedAt: row.publishedAt?.toISOString() ?? null,
});
const criterionProjection = (row: typeof capabilityCriteria.$inferSelect) => ({
  id: row.id,
  disciplineId: row.disciplineId,
  code: row.code,
  name: row.name,
  description: row.description,
  scaleVersionId: row.scaleVersionId,
  anchors: row.anchors,
  revision: row.revision,
  version: row.version,
  archivedAt: row.archivedAt?.toISOString() ?? null,
});
async function leadScope(connection: Reader, username: string, disciplineId: number, lock = false) {
  const actor = await actorFrom(connection, username, lock);
  const query = connection.select().from(disciplines).where(eq(disciplines.id, disciplineId));
  const [discipline] = await (lock ? query.for("update") : query);
  if (!discipline || discipline.leadEmployeeId !== actor.employeeId) throw notFound();
  return { discipline, actor };
}
async function criterionInput(connection: Reader, value: unknown) {
  const body = inputObject(value, ["code", "name", "description", "scaleVersionId", "anchors"]);
  const scaleVersionId = positiveInteger(body.scaleVersionId);
  const [scale] = await connection
    .select()
    .from(capabilityScaleVersions)
    .where(
      and(
        eq(capabilityScaleVersions.id, scaleVersionId),
        eq(capabilityScaleVersions.state, "published")
      )
    );
  if (!scale)
    throw new CapabilityError(409, "scale_not_published", "Select a published proficiency scale");
  if (!Array.isArray(body.anchors)) return invalidInput();
  const anchors = body.anchors.map((value: unknown) => {
    const row = inputObject(value, ["rank", "text"]);
    return { rank: positiveInteger(row.rank), text: plainText(row.text, 4000, true) };
  });
  anchors.sort((a, b) => a.rank - b.rank);
  if (
    anchors.length !== scale.levels.length ||
    anchors.some((anchor, index) => anchor.rank !== scale.levels[index]?.rank)
  )
    return invalidInput();
  return {
    code: criterionCode(body.code),
    name: plainText(body.name, 200, true),
    description: plainText(body.description, 4000),
    scaleVersionId,
    anchors,
  };
}
const frameworkProjection = (row: typeof competencyFrameworkVersions.$inferSelect) => ({
  id: row.id,
  competencyId: row.competencyId,
  revision: row.revision,
  state: row.state,
  snapshot: row.snapshot,
  version: row.version,
  publishedAt: row.publishedAt?.toISOString() ?? null,
});
async function frameworkResponses(
  connection: Reader,
  rows: Array<typeof competencyFrameworkVersions.$inferSelect>
) {
  const snapshots = await enrichFrameworkSnapshots(
    connection,
    rows.map((row) => row.snapshot)
  );
  return rows.map((row, index) => ({ ...frameworkProjection(row), snapshot: snapshots[index]! }));
}
async function frameworkResponse(
  connection: Reader,
  row: typeof competencyFrameworkVersions.$inferSelect
) {
  return (await frameworkResponses(connection, [row]))[0]!;
}
function frameworkInput(value: unknown, update = false) {
  const body = inputObject(
    value,
    update ? ["scaleVersionId", "criteria", "version"] : ["scaleVersionId", "criteria"]
  );
  if (!Array.isArray(body.criteria) || !body.criteria.length) return invalidInput();
  const ids = new Set<number>();
  const criteria = body.criteria.map((value: unknown) => {
    const row = inputObject(value, ["criterionId", "targetRank"]);
    const criterionId = positiveInteger(row.criterionId);
    const targetRank = positiveInteger(row.targetRank);
    if (ids.has(criterionId)) return invalidInput();
    ids.add(criterionId);
    return { criterionId, targetRank };
  });
  return {
    scaleVersionId: positiveInteger(body.scaleVersionId),
    criteria,
    version: update ? positiveInteger(body.version) : 1,
  };
}
async function trustedSnapshot(
  tx: Transaction,
  competency: typeof competencies.$inferSelect,
  discipline: typeof disciplines.$inferSelect,
  input: ReturnType<typeof frameworkInput>
): Promise<FrameworkSnapshot> {
  const [scale] = await tx
    .select()
    .from(capabilityScaleVersions)
    .where(
      and(
        eq(capabilityScaleVersions.id, input.scaleVersionId),
        eq(capabilityScaleVersions.state, "published")
      )
    );
  if (!scale)
    throw new CapabilityError(409, "scale_not_published", "Select a published proficiency scale");
  const rows = await tx
    .select()
    .from(capabilityCriteria)
    .where(
      inArray(
        capabilityCriteria.id,
        input.criteria.map((row) => row.criterionId)
      )
    )
    .orderBy(asc(capabilityCriteria.id))
    .for("update");
  const criteria = input.criteria.map((selection) => {
    const row = rows.find((row) => row.id === selection.criterionId);
    if (
      !row ||
      row.archivedAt ||
      row.disciplineId !== discipline.id ||
      row.scaleVersionId !== scale.id ||
      !scale.levels.some((level) => level.rank === selection.targetRank)
    )
      return invalidInput();
    if (
      row.anchors.length !== scale.levels.length ||
      row.anchors.some(
        (anchor, index) => anchor.rank !== scale.levels[index]?.rank || !anchor.text.trim()
      )
    )
      return invalidInput();
    return {
      criterionId: row.id,
      criterionRevision: row.revision,
      name: row.name,
      description: row.description,
      anchors: row.anchors,
      targetRank: selection.targetRank,
    };
  });
  return {
    competencyId: competency.id,
    competencyName: competency.name,
    disciplineId: discipline.id,
    disciplineName: discipline.name,
    scaleVersionId: scale.id,
    levels: scale.levels,
    criteria,
  };
}
export type CapabilityFrameworkStore = ReturnType<typeof createCapabilityFrameworkStore>;
export function createCapabilityFrameworkStore(database: Database = db) {
  async function frameworkScope(tx: Transaction, competencyId: number, username: string) {
    const [scope] = await tx
      .select({ disciplineId: competencies.disciplineId })
      .from(competencies)
      .where(eq(competencies.id, competencyId));
    if (!scope) {
      await actorFrom(tx, username);
      throw notFound();
    }
    const { discipline, actor } = await leadScope(tx, username, scope.disciplineId, true);
    const [competency] = await tx
      .select()
      .from(competencies)
      .where(eq(competencies.id, competencyId))
      .for("update");
    if (!competency || competency.disciplineId !== discipline.id) throw notFound();
    return { discipline, competency, actor };
  }
  async function criterionWrite(
    id: number,
    username: string,
    run: (
      tx: Transaction,
      row: typeof capabilityCriteria.$inferSelect,
      actor: Awaited<ReturnType<typeof actorFrom>>
    ) => Promise<ReturnType<typeof criterionProjection>>
  ) {
    return database.transaction(async (tx) => {
      const [scope] = await tx
        .select({ disciplineId: capabilityCriteria.disciplineId })
        .from(capabilityCriteria)
        .where(eq(capabilityCriteria.id, id));
      if (!scope) {
        await actorFrom(tx, username);
        throw notFound();
      }
      const { actor } = await leadScope(tx, username, scope.disciplineId, true);
      const [row] = await tx
        .select()
        .from(capabilityCriteria)
        .where(eq(capabilityCriteria.id, id))
        .for("update");
      if (!row) throw notFound();
      return run(tx, row, actor);
    });
  }
  async function frameworkWrite(
    id: number,
    username: string,
    run: (
      tx: Transaction,
      row: typeof competencyFrameworkVersions.$inferSelect,
      scope: Awaited<ReturnType<typeof frameworkScope>>
    ) => Promise<ReturnType<typeof frameworkProjection>>
  ) {
    return database.transaction(async (tx) => {
      const [reference] = await tx
        .select({ competencyId: competencyFrameworkVersions.competencyId })
        .from(competencyFrameworkVersions)
        .where(eq(competencyFrameworkVersions.id, id));
      if (!reference) {
        await actorFrom(tx, username);
        throw notFound();
      }
      const scope = await frameworkScope(tx, reference.competencyId, username);
      const [row] = await tx
        .select()
        .from(competencyFrameworkVersions)
        .where(eq(competencyFrameworkVersions.id, id))
        .for("update");
      if (!row) throw notFound();
      return run(tx, row, scope);
    });
  }
  async function scaleWrite(
    username: string,
    run: (
      tx: Transaction,
      rows: Array<typeof capabilityScaleVersions.$inferSelect>,
      actor: Awaited<ReturnType<typeof actorFrom>>
    ) => Promise<ReturnType<typeof scaleProjection>>
  ) {
    return retryTransaction(() =>
      database.transaction(
        async (tx) => {
          // The advisory lock serializes even the first revision. READ COMMITTED sees the prior writer after the wait.
          await tx.execute(sql`select pg_advisory_xact_lock(730031, 1)`);
          const actor = await actorFrom(tx, username, true);
          if (!hasPermission(actor.securityRole, "manage:settings"))
            throw new CapabilityError(
              403,
              "settings_access_denied",
              "Settings administration required"
            );
          const rows = await tx
            .select()
            .from(capabilityScaleVersions)
            .orderBy(asc(capabilityScaleVersions.revision))
            .for("update");
          return run(tx, rows, actor);
        },
        { isolationLevel: "read committed" }
      )
    );
  }
  return {
    async listPublishedScales(username: string) {
      await actorFrom(database, username);
      return (
        await database
          .select()
          .from(capabilityScaleVersions)
          .where(eq(capabilityScaleVersions.state, "published"))
          .orderBy(desc(capabilityScaleVersions.revision))
      ).map(scaleProjection);
    },
    async listScales(username: string) {
      const actor = await actorFrom(database, username);
      if (!hasPermission(actor.securityRole, "manage:settings"))
        throw new CapabilityError(
          403,
          "settings_access_denied",
          "Settings administration required"
        );
      return (
        await database
          .select()
          .from(capabilityScaleVersions)
          .orderBy(desc(capabilityScaleVersions.revision))
      ).map(scaleProjection);
    },
    async listFrameworks(competencyId: number, username: string) {
      return database.transaction(async (tx) => {
        await frameworkScope(tx, competencyId, username);
        const rows = await tx
          .select()
          .from(competencyFrameworkVersions)
          .where(eq(competencyFrameworkVersions.competencyId, competencyId))
          .orderBy(desc(competencyFrameworkVersions.revision))
          .for("update");
        return frameworkResponses(tx, rows);
      });
    },
    async updateFramework(id: number, value: unknown, username: string) {
      return frameworkWrite(id, username, async (tx, row, { competency, discipline, actor }) => {
        const input = frameworkInput(value, true);
        versionCheck(row, input.version);
        draftOnly(row);
        const snapshot = await trustedSnapshot(tx, competency, discipline, input);
        await tx
          .update(competencyFrameworkVersions)
          .set({ snapshot, version: row.version + 1, updatedAt: new Date() })
          .where(eq(competencyFrameworkVersions.id, id));
        await tx.insert(auditEvents).values({
          entityType: "capability_framework",
          entityId: id,
          action: "draft_updated",
          changedBy: username,
          changedByEmployeeId: actor.employeeId,
          details: { revision: row.revision, version: row.version + 1 },
        });
        return frameworkResponse(tx, { ...row, snapshot, version: row.version + 1 });
      });
    },
    async publishFramework(id: number, value: unknown, username: string) {
      return frameworkWrite(id, username, async (tx, row, { competency, discipline, actor }) => {
        const { version } = versionBody(value);
        versionCheck(row, version);
        draftOnly(row);
        const sourceChanged = () =>
          new CapabilityError(
            409,
            "source_changed",
            "Definitions changed; refresh and preview the draft before publishing"
          );
        let snapshot: FrameworkSnapshot;
        try {
          snapshot = await trustedSnapshot(
            tx,
            competency,
            discipline,
            frameworkInput({
              scaleVersionId: row.snapshot.scaleVersionId,
              criteria: row.snapshot.criteria.map((criterion) => ({
                criterionId: criterion.criterionId,
                targetRank: criterion.targetRank,
              })),
            })
          );
        } catch (error) {
          if (error instanceof CapabilityError) throw sourceChanged();
          throw error;
        }
        if (!isDeepStrictEqual(snapshot, row.snapshot)) throw sourceChanged();
        const publishedAt = databaseNow();
        await tx
          .update(competencyFrameworkVersions)
          .set({
            state: "published",
            publishedAt,
            publishedByEmployeeId: actor.employeeId,
            updatedAt: publishedAt,
            version: version + 1,
          })
          .where(eq(competencyFrameworkVersions.id, id));
        await tx.insert(auditEvents).values({
          entityType: "capability_framework",
          entityId: id,
          action: "published",
          changedBy: username,
          changedByEmployeeId: actor.employeeId,
          details: { competencyId: row.competencyId, revision: row.revision },
        });
        return frameworkResponse(tx, {
          ...row,
          state: "published",
          publishedAt,
          version: version + 1,
        });
      });
    },
    async retireFramework(id: number, value: unknown, username: string) {
      return frameworkWrite(id, username, async (tx, row, { actor }) => {
        const { version } = versionBody(value);
        versionCheck(row, version);
        if (row.state !== "published")
          throw new CapabilityError(
            409,
            "invalid_state",
            "Only a published framework can be retired"
          );
        await tx
          .update(competencyFrameworkVersions)
          .set({ state: "retired", updatedAt: new Date(), version: version + 1 })
          .where(eq(competencyFrameworkVersions.id, id));
        await tx.insert(auditEvents).values({
          entityType: "capability_framework",
          entityId: id,
          action: "retired",
          changedBy: username,
          changedByEmployeeId: actor.employeeId,
          details: { competencyId: row.competencyId, revision: row.revision },
        });
        return frameworkResponse(tx, { ...row, state: "retired", version: version + 1 });
      });
    },
    async latestFramework(competencyId: number, username: string) {
      await actorFrom(database, username);
      const [row] = await database
        .select()
        .from(competencyFrameworkVersions)
        .where(
          and(
            eq(competencyFrameworkVersions.competencyId, competencyId),
            inArray(competencyFrameworkVersions.state, ["published", "retired"])
          )
        )
        .orderBy(desc(competencyFrameworkVersions.revision))
        .limit(1);
      return row?.state === "published" ? frameworkResponse(database, row) : null;
    },
    async createFramework(competencyId: number, value: unknown, username: string) {
      return database.transaction(
        async (tx) => {
          const { competency, discipline, actor } = await frameworkScope(
            tx,
            competencyId,
            username
          );
          const input = frameworkInput(value);
          // frameworkScope holds the stable competency parent, including revision
          // one. READ COMMITTED below refreshes this read after a parent-lock wait.
          const versions = await tx
            .select()
            .from(competencyFrameworkVersions)
            .where(eq(competencyFrameworkVersions.competencyId, competencyId))
            .orderBy(asc(competencyFrameworkVersions.revision))
            .for("update");
          if (versions.some((row) => row.state === "draft"))
            throw new CapabilityError(409, "draft_exists", "Refresh the existing framework draft");
          const snapshot = await trustedSnapshot(tx, competency, discipline, input);
          const revision = (versions.at(-1)?.revision ?? 0) + 1;
          const [{ id }] = await tx
            .insert(competencyFrameworkVersions)
            .values({ competencyId, revision, snapshot, createdByEmployeeId: actor.employeeId })
            .returning({ id: competencyFrameworkVersions.id });
          await tx.insert(auditEvents).values({
            entityType: "capability_framework",
            entityId: id,
            action: "created",
            changedBy: username,
            changedByEmployeeId: actor.employeeId,
            details: { competencyId, revision },
          });
          const [row] = await tx
            .select()
            .from(competencyFrameworkVersions)
            .where(eq(competencyFrameworkVersions.id, id));
          return frameworkResponse(tx, row!);
        },
        { isolationLevel: "read committed" }
      );
    },
    async getFramework(id: number, username: string) {
      await actorFrom(database, username);
      const [row] = await database
        .select()
        .from(competencyFrameworkVersions)
        .where(eq(competencyFrameworkVersions.id, id));
      if (!row) throw notFound();
      if (row.state === "draft") {
        const [competency] = await database
          .select()
          .from(competencies)
          .where(eq(competencies.id, row.competencyId));
        if (!competency) throw notFound();
        await leadScope(database, username, competency.disciplineId);
      }
      return frameworkResponse(database, row);
    },
    async updateCriterion(id: number, value: unknown, username: string) {
      return criterionWrite(id, username, async (tx, row, actor) => {
        const body = inputObject(value, [
          "code",
          "name",
          "description",
          "scaleVersionId",
          "anchors",
          "version",
        ]);
        const version = positiveInteger(body.version);
        versionCheck(row, version);
        if (row.archivedAt)
          throw new CapabilityError(
            409,
            "criterion_archived",
            "Archived criteria cannot be edited"
          );
        const { version: _version, ...definition } = body;
        const input = await criterionInput(tx, definition);
        if (input.code !== row.code)
          throw new CapabilityError(
            409,
            "criterion_identity_immutable",
            "Criterion codes cannot be changed or repurposed"
          );
        const changed =
          input.name !== row.name ||
          input.description !== row.description ||
          input.scaleVersionId !== row.scaleVersionId ||
          JSON.stringify(input.anchors) !== JSON.stringify(row.anchors);
        const revision = row.revision + (changed ? 1 : 0);
        await tx
          .update(capabilityCriteria)
          .set({ ...input, revision, version: version + 1, updatedAt: new Date() })
          .where(eq(capabilityCriteria.id, id));
        await tx.insert(auditEvents).values({
          entityType: "capability_criterion",
          entityId: id,
          action: "updated",
          changedBy: username,
          changedByEmployeeId: actor.employeeId,
          details: { revision, previousRevision: row.revision },
        });
        return criterionProjection({ ...row, ...input, revision, version: version + 1 });
      });
    },
    async archiveCriterion(id: number, value: unknown, username: string) {
      return criterionWrite(id, username, async (tx, row, actor) => {
        const { version } = versionBody(value);
        versionCheck(row, version);
        if (row.archivedAt)
          throw new CapabilityError(409, "criterion_archived", "Criterion already archived");
        const archivedAt = databaseNow();
        await tx
          .update(capabilityCriteria)
          .set({ archivedAt, version: version + 1, updatedAt: archivedAt })
          .where(eq(capabilityCriteria.id, id));
        await tx.insert(auditEvents).values({
          entityType: "capability_criterion",
          entityId: id,
          action: "archived",
          changedBy: username,
          changedByEmployeeId: actor.employeeId,
          details: { revision: row.revision },
        });
        return criterionProjection({ ...row, archivedAt, version: version + 1 });
      });
    },
    async listCriteria(disciplineId: number, username: string) {
      await leadScope(database, username, disciplineId);
      return (
        await database
          .select()
          .from(capabilityCriteria)
          .where(eq(capabilityCriteria.disciplineId, disciplineId))
          .orderBy(asc(capabilityCriteria.id))
      ).map(criterionProjection);
    },
    async createCriterion(disciplineId: number, value: unknown, username: string) {
      return database.transaction(async (tx) => {
        const { actor } = await leadScope(tx, username, disciplineId, true);
        const input = await criterionInput(tx, value);
        const [duplicate] = await tx
          .select({ id: capabilityCriteria.id })
          .from(capabilityCriteria)
          .where(
            and(
              eq(capabilityCriteria.disciplineId, disciplineId),
              eq(capabilityCriteria.code, input.code)
            )
          );
        if (duplicate)
          throw new CapabilityError(
            409,
            "criterion_code_in_use",
            "Criterion codes cannot be reused"
          );
        const [{ id }] = await tx
          .insert(capabilityCriteria)
          .values({ ...input, disciplineId, createdByEmployeeId: actor.employeeId })
          .returning({ id: capabilityCriteria.id });
        await tx.insert(auditEvents).values({
          entityType: "capability_criterion",
          entityId: id,
          action: "created",
          changedBy: username,
          changedByEmployeeId: actor.employeeId,
          details: { disciplineId, code: input.code, revision: 1 },
        });
        const [row] = await tx
          .select()
          .from(capabilityCriteria)
          .where(eq(capabilityCriteria.id, id));
        return criterionProjection(row!);
      });
    },
    async createScale(value: unknown, username: string) {
      return scaleWrite(username, async (tx, rows, actor) => {
        const input = scaleInput(value, false);
        const revision = (rows.at(-1)?.revision ?? 0) + 1;
        const [{ id }] = await tx
          .insert(capabilityScaleVersions)
          .values({ revision, levels: input.levels, createdByEmployeeId: actor.employeeId })
          .returning({ id: capabilityScaleVersions.id });
        await tx.insert(auditEvents).values({
          entityType: "capability_scale",
          entityId: id,
          action: "created",
          changedBy: username,
          changedByEmployeeId: actor.employeeId,
          details: { revision },
        });
        const [row] = await tx
          .select()
          .from(capabilityScaleVersions)
          .where(eq(capabilityScaleVersions.id, id));
        return scaleProjection(row!);
      });
    },
    async updateScale(id: number, value: unknown, username: string) {
      return scaleWrite(username, async (tx, rows, actor) => {
        const input = scaleInput(value, true);
        const row = rows.find((row) => row.id === id);
        if (!row) throw notFound();
        versionCheck(row, input.version);
        draftOnly(row);
        await tx
          .update(capabilityScaleVersions)
          .set({ levels: input.levels, version: row.version + 1, updatedAt: new Date() })
          .where(eq(capabilityScaleVersions.id, id));
        await tx.insert(auditEvents).values({
          entityType: "capability_scale",
          entityId: id,
          action: "draft_updated",
          changedBy: username,
          changedByEmployeeId: actor.employeeId,
          details: { revision: row.revision, version: row.version + 1 },
        });
        return scaleProjection({ ...row, levels: input.levels, version: row.version + 1 });
      });
    },
    async publishScale(id: number, value: unknown, username: string) {
      return scaleWrite(username, async (tx, rows, actor) => {
        const { version } = versionBody(value);
        const row = rows.find((row) => row.id === id);
        if (!row) throw notFound();
        versionCheck(row, version);
        draftOnly(row);
        scaleInput({ levels: row.levels }, false);
        const publishedAt = databaseNow();
        await tx
          .update(capabilityScaleVersions)
          .set({
            state: "published",
            publishedAt,
            publishedByEmployeeId: actor.employeeId,
            updatedAt: publishedAt,
            version: version + 1,
          })
          .where(eq(capabilityScaleVersions.id, id));
        await tx.insert(auditEvents).values({
          entityType: "capability_scale",
          entityId: id,
          action: "published",
          changedBy: username,
          changedByEmployeeId: actor.employeeId,
          details: { revision: row.revision },
        });
        return scaleProjection({ ...row, state: "published", publishedAt, version: version + 1 });
      });
    },
    async currentScale(username: string) {
      await actorFrom(database, username);
      const [row] = await database
        .select()
        .from(capabilityScaleVersions)
        .where(eq(capabilityScaleVersions.state, "published"))
        .orderBy(desc(capabilityScaleVersions.revision))
        .limit(1);
      return row ? scaleProjection(row) : null;
    },
  };
}
