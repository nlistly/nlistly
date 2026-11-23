import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  protectCountPartition,
  type PrivateCountCell,
  type CapabilityQualification,
  type CapabilityTeam,
  type CapabilityTeamSummary,
  type DevelopmentActionState,
  type ReviewState,
  type SecurityRole,
} from "@nlistly/shared";
import { db } from "../index.js";
import {
  capabilityDevelopmentActions,
  competencies,
  competencyReviews,
  disciplines,
  employeeCompetencyAwards,
  employees,
  roles,
} from "../schema.js";
import { resolveCapabilityActor } from "../../features/capability/capabilityAccess.js";
import { CapabilityError } from "../../features/capability/capabilityError.js";
import { readTeamAnalytics } from "./capabilityAnalytics.js";
import { currentLineManagedTeams } from "./capabilityTeamScope.js";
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
export type CapabilityTeamStore = ReturnType<typeof createCapabilityTeamStore>;
export function createCapabilityTeamStore(database: Database = db) {
  async function lineManaged(tx: Transaction, username: string): Promise<CapabilityTeamSummary[]> {
    const actor = await actorFrom(tx, username);
    return currentLineManagedTeams(tx, actor.employeeId);
  }
  return {
    async listTeams(username: string) {
      return database.transaction((tx) => lineManaged(tx, username), {
        isolationLevel: "repeatable read",
        accessMode: "read only",
      });
    },
    async getTeam(id: number, username: string): Promise<CapabilityTeam> {
      return database.transaction(
        async (tx) => {
          const team = (await lineManaged(tx, username)).find((row) => row.id === id);
          if (!team) throw new CapabilityError(404, "not_found", "Record not found");
          const asAt = new Date().toISOString();
          const cohort = and(eq(employees.teamId, id), eq(employees.disabled, false));
          const people = await tx
            .select({
              id: employees.id,
              firstName: employees.firstName,
              lastName: employees.lastName,
              roleId: roles.id,
              roleName: roles.name,
              roleTitle: roles.title,
              competencyId: competencies.id,
              competencyName: competencies.name,
              disciplineId: disciplines.id,
              disciplineName: disciplines.name,
            })
            .from(employees)
            .leftJoin(roles, eq(employees.roleId, roles.id))
            .leftJoin(competencies, eq(roles.competencyId, competencies.id))
            .leftJoin(disciplines, eq(competencies.disciplineId, disciplines.id))
            .where(cohort)
            .orderBy(asc(employees.id));
          const awards = await tx
            .select({
              employeeId: employees.id,
              id: competencies.id,
              name: competencies.name,
              disciplineId: disciplines.id,
              disciplineName: disciplines.name,
            })
            .from(employeeCompetencyAwards)
            .innerJoin(employees, eq(employeeCompetencyAwards.employeeId, employees.id))
            .innerJoin(competencies, eq(employeeCompetencyAwards.competencyId, competencies.id))
            .innerJoin(disciplines, eq(competencies.disciplineId, disciplines.id))
            .where(and(cohort, isNull(employeeCompetencyAwards.revokedAt)))
            .orderBy(asc(competencies.id));
          const qualifications = new Map<number, CapabilityQualification>();
          const held = new Map<number, Set<number>>();
          for (const a of awards) {
            qualifications.set(a.id, {
              id: a.id,
              name: a.name,
              disciplineId: a.disciplineId,
              disciplineName: a.disciplineName,
            });
            const ids = held.get(a.employeeId) ?? new Set<number>();
            ids.add(a.id);
            held.set(a.employeeId, ids);
          }
          const matrix = people.map((p) => {
            if (p.competencyId !== null)
              qualifications.set(p.competencyId, {
                id: p.competencyId,
                name: p.competencyName!,
                disciplineId: p.disciplineId!,
                disciplineName: p.disciplineName!,
              });
            return {
              id: p.id,
              firstName: p.firstName,
              lastName: p.lastName,
              role:
                p.roleId !== null
                  ? {
                      id: p.roleId,
                      name: p.roleName!,
                      title: p.roleTitle!,
                      competencyId: p.competencyId!,
                    }
                  : null,
              activeCompetencyIds: [...(held.get(p.id) ?? [])].sort((a, b) => a - b),
            };
          });
          const withRole = matrix.filter((p) => p.role !== null);
          const recognised = withRole.filter((p) =>
            p.activeCompetencyIds.includes(p.role!.competencyId)
          ).length;
          // Query only structural states and aggregates for the fixed current team.
          // No evidence, per-employee record arrays or private IDs are fetched.
          const reviewStates: ReviewState[] = [
            "draft",
            "self_submitted",
            "reviewer_submitted",
            "approved",
            "rejected",
            "withdrawn",
          ];
          const actionStates: DevelopmentActionState[] = [
            "proposed",
            "planned",
            "in_progress",
            "completed",
            "declined",
            "cancelled",
          ];
          const reviewRows = await tx
            .select({
              state: competencyReviews.state,
              count: sql<number | string>`count(*)`,
              contributors: sql<number | string>`count(distinct ${competencyReviews.employeeId})`,
            })
            .from(competencyReviews)
            .innerJoin(employees, eq(competencyReviews.employeeId, employees.id))
            .where(cohort)
            .groupBy(competencyReviews.state);
          const [reviewTotal] = await tx
            .select({
              count: sql<number | string>`count(*)`,
              contributors: sql<number | string>`count(distinct ${competencyReviews.employeeId})`,
            })
            .from(competencyReviews)
            .innerJoin(employees, eq(competencyReviews.employeeId, employees.id))
            .where(cohort);
          const actionRows = await tx
            .select({
              state: capabilityDevelopmentActions.state,
              count: sql<number | string>`count(*)`,
              contributors: sql<
                number | string
              >`count(distinct ${capabilityDevelopmentActions.employeeId})`,
            })
            .from(capabilityDevelopmentActions)
            .innerJoin(employees, eq(capabilityDevelopmentActions.employeeId, employees.id))
            .where(cohort)
            .groupBy(capabilityDevelopmentActions.state);
          const [actionTotal] = await tx
            .select({
              count: sql<number | string>`count(*)`,
              contributors: sql<
                number | string
              >`count(distinct ${capabilityDevelopmentActions.employeeId})`,
            })
            .from(capabilityDevelopmentActions)
            .innerJoin(employees, eq(capabilityDevelopmentActions.employeeId, employees.id))
            .where(cohort);
          const [acceptedTotal] = await tx
            .select({
              count: sql<number | string>`count(*)`,
              contributors: sql<
                number | string
              >`count(distinct ${capabilityDevelopmentActions.employeeId})`,
            })
            .from(capabilityDevelopmentActions)
            .innerJoin(employees, eq(capabilityDevelopmentActions.employeeId, employees.id))
            .where(
              and(
                cohort,
                inArray(capabilityDevelopmentActions.state, ["planned", "in_progress", "completed"])
              )
            );
          const cell = (
            row: { count: number | string; contributors: number | string } | undefined
          ): PrivateCountCell => ({
            count: Number(row?.count ?? 0),
            contributors: Number(row?.contributors ?? 0),
          });
          const reviews = Object.fromEntries(
            reviewStates.map((state) => [
              state,
              cell(reviewRows.find((row) => row.state === state)),
            ])
          ) as Record<ReviewState | "total", PrivateCountCell>;
          reviews.total = cell(reviewTotal);
          const actions = Object.fromEntries(
            actionStates.map((state) => [
              state,
              cell(actionRows.find((row) => row.state === state)),
            ])
          ) as Record<DevelopmentActionState | "total" | "acceptedTotal", PrivateCountCell>;
          actions.total = cell(actionTotal);
          actions.acceptedTotal = cell(acceptedTotal);
          const analytics = await readTeamAnalytics(tx, id, asAt, people);
          return {
            team,
            asAt,
            analytics,
            coverage: {
              activeEmployees: people.length,
              withRole: withRole.length,
              requiredQualificationRecognised: recognised,
              requiredQualificationNotRecorded: withRole.length - recognised,
              roleless: people.length - withRole.length,
            },
            workflow: {
              period: "all_time",
              cohort: "current_active_team",
              reviews: protectCountPartition(people.length, reviews, "reviews"),
              actions: protectCountPartition(people.length, actions, "actions"),
            },
            matrix: {
              qualifications: [...qualifications.values()].sort((a, b) => a.id - b.id),
              employees: matrix,
            },
          };
        },
        { isolationLevel: "repeatable read", accessMode: "read only" }
      );
    },
  };
}
