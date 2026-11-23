import { db } from "../index.js";
import { loadOrganisationScope } from "../organisation/organisation.js";
import { operationalEmployeePredicate, withOperationalScope } from "../scope/operationalScope.js";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { CapabilityCatalogue, CapabilityDirectoryEntry, SecurityRole } from "@nlistly/shared";
import { resolveCapabilityActor } from "../../features/capability/capabilityAccess.js";
import { CapabilityError } from "../../features/capability/capabilityError.js";
import {
  capabilityScaleVersions,
  competencies,
  competencyFrameworkVersions,
  disciplines,
  employeeCompetencyAwards,
  employees,
  roles,
  teams,
} from "../schema.js";
import { createCapabilityAppointmentStore } from "./capabilityAppointments.js";

export type CapabilityCatalogueStore = {
  catalogue: (username: string) => Promise<CapabilityCatalogue>;
  directory: (username: string) => Promise<CapabilityDirectoryEntry[]>;
  leadAwards: (disciplineId: number, username: string) => Promise<CapabilityDirectoryEntry[]>;
};
export function createCapabilityCatalogueStore(database: typeof db = db): CapabilityCatalogueStore {
  const appointments = createCapabilityAppointmentStore(database);
  type Transaction = Parameters<Parameters<typeof database.transaction>[0]>[0];
  async function publicDirectory(
    tx: Transaction,
    includeInactive = false,
    disciplineId?: number
  ): Promise<CapabilityDirectoryEntry[]> {
    const people = await tx
      .select({
        id: employees.id,
        firstName: employees.firstName,
        lastName: employees.lastName,
        primaryCompetencyId: employees.competencyId,
        teamId: teams.id,
        teamName: teams.name,
        roleId: roles.id,
        roleName: roles.name,
        roleTitle: roles.title,
      })
      .from(employees)
      .leftJoin(teams, eq(employees.teamId, teams.id))
      .leftJoin(roles, eq(employees.roleId, roles.id))
      .where(
        and(
          includeInactive ? undefined : eq(employees.disabled, false),
          disciplineId === undefined
            ? operationalEmployeePredicate()
            : sql`exists (select 1 from employee_competency_awards oda join competencies odc on odc.id = oda."competencyId" where oda."employeeId" = ${employees.id} and oda."revokedAt" is null and odc."disciplineId" = ${disciplineId})`
        )
      )
      .orderBy(asc(employees.id));
    const awards = await tx
      .select({
        id: employeeCompetencyAwards.id,
        version: employeeCompetencyAwards.version,
        employeeId: employeeCompetencyAwards.employeeId,
        competencyId: competencies.id,
        competencyName: competencies.name,
        disciplineId: disciplines.id,
        disciplineName: disciplines.name,
      })
      .from(employeeCompetencyAwards)
      .innerJoin(competencies, eq(employeeCompetencyAwards.competencyId, competencies.id))
      .innerJoin(disciplines, eq(competencies.disciplineId, disciplines.id))
      .where(
        and(
          isNull(employeeCompetencyAwards.revokedAt),
          disciplineId === undefined
            ? sql`exists (select 1 from employees ode where ode.id = ${employeeCompetencyAwards.employeeId} and ${operationalEmployeePredicate(sql`ode.id`, sql`ode."orgUnitId"`)})`
            : eq(competencies.disciplineId, disciplineId)
        )
      )
      .orderBy(asc(employeeCompetencyAwards.id));
    return people.map((row) => ({
      id: row.id,
      firstName: row.firstName,
      lastName: row.lastName,
      team:
        row.teamId !== null && row.teamName !== null
          ? { id: row.teamId, name: row.teamName }
          : null,
      role:
        row.roleId !== null && row.roleName !== null && row.roleTitle !== null
          ? { id: row.roleId, name: row.roleName, title: row.roleTitle }
          : null,
      awards: awards
        .filter((award) => award.employeeId === row.id)
        .map((award) => ({
          id: award.id,
          competencyId: award.competencyId,
          competencyName: award.competencyName,
          disciplineId: award.disciplineId,
          disciplineName: award.disciplineName,
          primary: row.primaryCompetencyId === award.competencyId,
          version: award.version,
        })),
    }));
  }
  return {
    async catalogue(username) {
      await appointments.resolveActor(username);
      return database.transaction(
        async (tx) => {
          const disciplineRows = await tx
            .select({ id: disciplines.id, name: disciplines.name })
            .from(disciplines)
            .orderBy(asc(disciplines.id));
          const competencyRows = await tx
            .select({
              id: competencies.id,
              name: competencies.name,
              disciplineId: competencies.disciplineId,
            })
            .from(competencies)
            .orderBy(asc(competencies.id));
          const roleRows = await tx
            .select({
              id: roles.id,
              name: roles.name,
              title: roles.title,
              competencyId: roles.competencyId,
            })
            .from(roles)
            .orderBy(asc(roles.id));
          const definitions = await tx
            .select({
              id: competencyFrameworkVersions.id,
              competencyId: competencyFrameworkVersions.competencyId,
              revision: competencyFrameworkVersions.revision,
              state: competencyFrameworkVersions.state,
              snapshot: competencyFrameworkVersions.snapshot,
              publishedAt: competencyFrameworkVersions.publishedAt,
            })
            .from(competencyFrameworkVersions)
            .where(inArray(competencyFrameworkVersions.state, ["published", "retired"]))
            .orderBy(desc(competencyFrameworkVersions.revision));
          const [scale] = await tx
            .select()
            .from(capabilityScaleVersions)
            .where(eq(capabilityScaleVersions.state, "published"))
            .orderBy(desc(capabilityScaleVersions.revision))
            .limit(1);
          return {
            disciplines: disciplineRows,
            roles: roleRows,
            competencies: competencyRows.map((row) => {
              const framework = definitions.find(
                (definition) => definition.competencyId === row.id
              );
              return {
                ...row,
                framework:
                  framework?.state === "published"
                    ? {
                        id: framework.id,
                        revision: framework.revision,
                        scaleVersionId: framework.snapshot.scaleVersionId,
                        publishedAt: framework.publishedAt?.toISOString() ?? null,
                      }
                    : null,
              };
            }),
            scale: scale
              ? {
                  id: scale.id,
                  revision: scale.revision,
                  state: scale.state,
                  levels: scale.levels,
                  version: scale.version,
                  publishedAt: scale.publishedAt?.toISOString() ?? null,
                }
              : null,
          };
        },
        { isolationLevel: "repeatable read", accessMode: "read only" }
      );
    },
    async directory(username) {
      return database.transaction(
        async (tx) => {
          const scope = await loadOrganisationScope(tx, username);
          return withOperationalScope(scope, () => publicDirectory(tx));
        },
        { isolationLevel: "repeatable read", accessMode: "read only" }
      );
    },
    async leadAwards(disciplineId, username) {
      return database.transaction(
        async (tx) => {
          const actor = await resolveCapabilityActor(username, async (name) => {
            const [p] = await tx.select().from(employees).where(eq(employees.namecode, name));
            return p
              ? {
                  id: p.id,
                  username: p.namecode,
                  securityRole: p.securityRole as SecurityRole | null,
                  disabled: p.disabled,
                }
              : undefined;
          });
          const [discipline] = await tx
            .select({ leadEmployeeId: disciplines.leadEmployeeId })
            .from(disciplines)
            .where(eq(disciplines.id, disciplineId));
          if (discipline?.leadEmployeeId !== actor.employeeId)
            throw new CapabilityError(404, "not_found", "Record not found");
          return publicDirectory(tx, true, disciplineId);
        },
        { isolationLevel: "repeatable read", accessMode: "read only" }
      );
    },
  };
}
