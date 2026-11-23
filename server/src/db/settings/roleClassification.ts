import { and, count, eq, inArray, ne, or, sql } from "drizzle-orm";
import type { CompetencyInput, DisciplineInput, PayBandInput } from "@nlistly/shared";
import { db as defaultDatabase } from "../index.js";
import {
  auditEvents,
  capabilityAssignmentExceptions,
  capabilityCareerTargets,
  capabilityCriteria,
  competencyFrameworkVersions,
  competencyReviews,
  employeeCompetencyAwards,
  competencies,
  disciplines,
  payBands,
  employees,
  roles,
} from "../schema.js";
import { CapabilityError } from "../../features/capability/capabilityError.js";
import { currentOperationalScope } from "../scope/operationalScopeContext.js";

type Transaction = Parameters<Parameters<typeof defaultDatabase.transaction>[0]>[0];
const historyConflict = () =>
  new CapabilityError(
    409,
    "capability_history",
    "Capability history must be retained; archive the definition instead"
  );
/** Current locking reads while the identity parent is locked. Actions retain
 * their criterion/target/review parents, so these guards also retain actions.
 * Framework JSON is not protected by a criterion FK: check snapshot scope too. */
async function guardCompetencyHistory(tx: Transaction, id: number) {
  const dependencies = await Promise.all([
    tx
      .select({ id: competencyFrameworkVersions.id })
      .from(competencyFrameworkVersions)
      .where(
        or(
          eq(competencyFrameworkVersions.competencyId, id),
          sql`${competencyFrameworkVersions.snapshot} -> 'competencyId' = ${JSON.stringify(id)}::jsonb`
        )
      )
      .limit(1)
      .for("update"),
    tx
      .select({ id: competencyReviews.id })
      .from(competencyReviews)
      .where(eq(competencyReviews.competencyId, id))
      .limit(1)
      .for("update"),
    tx
      .select({ id: employeeCompetencyAwards.id })
      .from(employeeCompetencyAwards)
      .where(eq(employeeCompetencyAwards.competencyId, id))
      .limit(1)
      .for("update"),
    tx
      .select({ id: capabilityCareerTargets.id })
      .from(capabilityCareerTargets)
      .where(eq(capabilityCareerTargets.competencyId, id))
      .limit(1)
      .for("update"),
    tx
      .select({ id: capabilityAssignmentExceptions.id })
      .from(capabilityAssignmentExceptions)
      .where(eq(capabilityAssignmentExceptions.requiredCompetencyId, id))
      .limit(1)
      .for("update"),
  ]);
  if (dependencies.some((rows) => rows.length)) throw historyConflict();
}

export type ClassificationWriteResult =
  | { status: "ok"; record: { id: number; name: string } }
  | { status: "not_found" | "duplicate" | "no_discipline" };
export type DisciplineRemovalResult =
  | { status: "ok" | "not_found" }
  | { status: "in_use"; competencyCount: number; roleCount: number; personCount: number };
export type CompetencyRemovalResult =
  { status: "ok" | "not_found" } | { status: "in_use"; roleCount: number; personCount: number };
export type PayBandRemovalResult = CompetencyRemovalResult;
export type RoleClassificationStore = {
  createPayBand: (input: PayBandInput, username: string) => Promise<ClassificationWriteResult>;
  findPayBand: (id: number) => Promise<{ id: number; name: string } | undefined>;
  updatePayBand: (
    id: number,
    input: PayBandInput,
    username: string
  ) => Promise<ClassificationWriteResult>;
  removePayBand: (id: number, username: string) => Promise<PayBandRemovalResult>;
  findCompetency: (id: number) => Promise<{ id: number; disciplineId: number } | undefined>;
  createDiscipline: (
    input: DisciplineInput,
    username: string
  ) => Promise<ClassificationWriteResult>;
  updateDiscipline: (
    id: number,
    input: DisciplineInput,
    username: string
  ) => Promise<ClassificationWriteResult>;
  removeDiscipline: (id: number, username: string) => Promise<DisciplineRemovalResult>;
  createCompetency: (
    input: CompetencyInput,
    username: string
  ) => Promise<ClassificationWriteResult>;
  updateCompetency: (
    id: number,
    input: CompetencyInput,
    username: string
  ) => Promise<ClassificationWriteResult>;
  removeCompetency: (id: number, username: string) => Promise<CompetencyRemovalResult>;
};

/** Lookup writes and their dependency guards share the transaction with their audit. */
export function createRoleClassificationStore(
  db: typeof defaultDatabase = defaultDatabase
): RoleClassificationStore {
  return {
    async createPayBand(input, username) {
      return db.transaction(async (tx) => {
        const [duplicate] = await tx.select().from(payBands).where(eq(payBands.name, input.name));
        if (duplicate) return { status: "duplicate" };
        const [result] = await tx.insert(payBands).values(input).returning({ id: payBands.id });
        const id = result.id;
        await tx.insert(auditEvents).values({
          entityType: "pay_band",
          entityId: id,
          action: "created",
          changedBy: username,
          changedByEmployeeId: currentOperationalScope()?.actorEmployeeId ?? null,
          details: input,
        });
        return { status: "ok", record: { id, ...input } };
      });
    },
    async findPayBand(id) {
      const [row] = await db.select().from(payBands).where(eq(payBands.id, id));
      return row;
    },
    async updatePayBand(id, input, username) {
      return db.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(payBands)
          .where(eq(payBands.id, id))
          .for("update");
        if (!existing) return { status: "not_found" };
        const [duplicate] = await tx
          .select()
          .from(payBands)
          .where(and(eq(payBands.name, input.name), ne(payBands.id, id)));
        if (duplicate) return { status: "duplicate" };
        await tx.update(payBands).set(input).where(eq(payBands.id, id));
        await tx.insert(auditEvents).values({
          entityType: "pay_band",
          entityId: id,
          action: "updated",
          changedBy: username,
          changedByEmployeeId: currentOperationalScope()?.actorEmployeeId ?? null,
          details: { before: existing, after: input },
        });
        return { status: "ok", record: { id, ...input } };
      });
    },
    async removePayBand(id, username) {
      return db.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(payBands)
          .where(eq(payBands.id, id))
          .for("update");
        if (!existing) return { status: "not_found" };
        const [r] = await tx.select({ n: count() }).from(roles).where(eq(roles.payBandId, id));
        const [p] = await tx
          .select({ n: count() })
          .from(employees)
          .innerJoin(roles, eq(employees.roleId, roles.id))
          .where(eq(roles.payBandId, id));
        const roleCount = Number(r?.n ?? 0);
        const personCount = Number(p?.n ?? 0);
        if (roleCount || personCount) return { status: "in_use", roleCount, personCount };
        await tx.delete(payBands).where(eq(payBands.id, id));
        await tx.insert(auditEvents).values({
          entityType: "pay_band",
          entityId: id,
          action: "deleted",
          changedBy: username,
          changedByEmployeeId: currentOperationalScope()?.actorEmployeeId ?? null,
          details: existing,
        });
        return { status: "ok" };
      });
    },
    async findCompetency(id) {
      const [row] = await db
        .select({ id: competencies.id, disciplineId: competencies.disciplineId })
        .from(competencies)
        .innerJoin(disciplines, eq(disciplines.id, competencies.disciplineId))
        .where(eq(competencies.id, id));
      return row;
    },
    async createDiscipline(input, username) {
      return db.transaction(async (tx) => {
        const [duplicate] = await tx
          .select()
          .from(disciplines)
          .where(eq(disciplines.name, input.name));
        if (duplicate) return { status: "duplicate" };
        const [result] = await tx
          .insert(disciplines)
          .values(input)
          .returning({ id: disciplines.id });
        const id = result.id;
        await tx.insert(auditEvents).values({
          entityType: "discipline",
          entityId: id,
          action: "created",
          changedBy: username,
          changedByEmployeeId: currentOperationalScope()?.actorEmployeeId ?? null,
          details: input,
        });
        return { status: "ok", record: { id, ...input } };
      });
    },
    async updateDiscipline(id, input, username) {
      return db.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(disciplines)
          .where(eq(disciplines.id, id))
          .for("update");
        if (!existing) return { status: "not_found" };
        const [duplicate] = await tx
          .select()
          .from(disciplines)
          .where(and(eq(disciplines.name, input.name), ne(disciplines.id, id)));
        if (duplicate) return { status: "duplicate" };
        await tx.update(disciplines).set(input).where(eq(disciplines.id, id));
        await tx.insert(auditEvents).values({
          entityType: "discipline",
          entityId: id,
          action: "updated",
          changedBy: username,
          changedByEmployeeId: currentOperationalScope()?.actorEmployeeId ?? null,
          details: { before: existing, after: input },
        });
        return { status: "ok", record: { id, ...input } };
      });
    },
    async removeDiscipline(id, username) {
      return db.transaction(async (tx) => {
        // Competency writes lock this same parent; a delete cannot race one.
        const [existing] = await tx
          .select()
          .from(disciplines)
          .where(eq(disciplines.id, id))
          .for("update");
        if (!existing) return { status: "not_found" };
        const criteria = await tx
          .select({ id: capabilityCriteria.id })
          .from(capabilityCriteria)
          .where(eq(capabilityCriteria.disciplineId, id))
          .limit(1)
          .for("update");
        const snapshots = await tx
          .select({ id: competencyFrameworkVersions.id })
          .from(competencyFrameworkVersions)
          .where(
            sql`${competencyFrameworkVersions.snapshot} -> 'disciplineId' = ${JSON.stringify(id)}::jsonb`
          )
          .limit(1)
          .for("update");
        if (criteria.length || snapshots.length) throw historyConflict();
        const competencyRows = await tx
          .select({ id: competencies.id })
          .from(competencies)
          .where(eq(competencies.disciplineId, id));
        const competencyIds = competencyRows.map((c) => c.id);
        const [r] = await tx
          .select({ n: count() })
          .from(roles)
          .innerJoin(competencies, eq(roles.competencyId, competencies.id))
          .where(eq(competencies.disciplineId, id));
        // A person can hold a different competency from their job role. Count
        // either relationship, once per person, including roleless employees.
        const [p] = competencyIds.length
          ? await tx
              .select({ n: count() })
              .from(employees)
              .leftJoin(roles, eq(employees.roleId, roles.id))
              .where(
                or(
                  inArray(employees.competencyId, competencyIds),
                  inArray(roles.competencyId, competencyIds)
                )
              )
          : [{ n: 0 }];
        const competencyCount = competencyRows.length;
        const roleCount = Number(r?.n ?? 0);
        const personCount = Number(p?.n ?? 0);
        if (competencyCount || roleCount || personCount)
          return { status: "in_use", competencyCount, roleCount, personCount };
        await tx.delete(disciplines).where(eq(disciplines.id, id));
        await tx.insert(auditEvents).values({
          entityType: "discipline",
          entityId: id,
          action: "deleted",
          changedBy: username,
          changedByEmployeeId: currentOperationalScope()?.actorEmployeeId ?? null,
          details: existing,
        });
        return { status: "ok" };
      });
    },
    async createCompetency(input, username) {
      return db.transaction(async (tx) => {
        const [parent] = await tx
          .select()
          .from(disciplines)
          .where(eq(disciplines.id, input.disciplineId))
          .for("update");
        if (!parent) return { status: "no_discipline" };
        const [duplicate] = await tx
          .select()
          .from(competencies)
          .where(
            and(
              eq(competencies.disciplineId, input.disciplineId),
              eq(competencies.name, input.name)
            )
          );
        if (duplicate) return { status: "duplicate" };
        const [result] = await tx
          .insert(competencies)
          .values(input)
          .returning({ id: competencies.id });
        const id = result.id;
        await tx.insert(auditEvents).values({
          entityType: "competency",
          entityId: id,
          action: "created",
          changedBy: username,
          changedByEmployeeId: currentOperationalScope()?.actorEmployeeId ?? null,
          details: input,
        });
        return { status: "ok", record: { id, ...input } };
      });
    },
    async updateCompetency(id, input, username) {
      return db.transaction(async (tx) => {
        const [parent] = await tx
          .select()
          .from(disciplines)
          .where(eq(disciplines.id, input.disciplineId))
          .for("update");
        if (!parent) return { status: "no_discipline" };
        const [existing] = await tx
          .select()
          .from(competencies)
          .where(eq(competencies.id, id))
          .for("update");
        if (!existing) return { status: "not_found" };
        if (input.disciplineId !== existing.disciplineId) await guardCompetencyHistory(tx, id);
        const [duplicate] = await tx
          .select()
          .from(competencies)
          .where(
            and(
              eq(competencies.disciplineId, input.disciplineId),
              eq(competencies.name, input.name),
              ne(competencies.id, id)
            )
          );
        if (duplicate) return { status: "duplicate" };
        await tx.update(competencies).set(input).where(eq(competencies.id, id));
        await tx.insert(auditEvents).values({
          entityType: "competency",
          entityId: id,
          action: "updated",
          changedBy: username,
          changedByEmployeeId: currentOperationalScope()?.actorEmployeeId ?? null,
          details: { before: existing, after: input },
        });
        return { status: "ok", record: { id, ...input } };
      });
    },
    async removeCompetency(id, username) {
      return db.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(competencies)
          .where(eq(competencies.id, id))
          .for("update");
        if (!existing) return { status: "not_found" };
        await guardCompetencyHistory(tx, id);
        const [r] = await tx.select({ n: count() }).from(roles).where(eq(roles.competencyId, id));
        const [p] = await tx
          .select({ n: count() })
          .from(employees)
          .leftJoin(roles, eq(employees.roleId, roles.id))
          .where(or(eq(employees.competencyId, id), eq(roles.competencyId, id)));
        const roleCount = Number(r?.n ?? 0);
        const personCount = Number(p?.n ?? 0);
        if (roleCount || personCount) return { status: "in_use", roleCount, personCount };
        await tx.delete(competencies).where(eq(competencies.id, id));
        await tx.insert(auditEvents).values({
          entityType: "competency",
          entityId: id,
          action: "deleted",
          changedBy: username,
          changedByEmployeeId: currentOperationalScope()?.actorEmployeeId ?? null,
          details: existing,
        });
        return { status: "ok" };
      });
    },
  };
}
