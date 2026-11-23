import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { basename, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import {
  readHistoricalExpectations,
  inspectHistoricalWorkbook,
  DEFAULT_HISTORICAL_COLUMNS,
} from "../src/features/transfer/historicalWorkbook.js";
import { postgresConnectionConfiguration } from "../src/config/configuration.js";

import {
  auditEvents,
  capabilityCriteria,
  capabilityScaleVersions,
  competencies,
  competencyFrameworkVersions,
  disciplines,
  employees,
  historicalCapabilityMappings,
  organisationControl,
  roleCapabilitySettings,
  roles,
} from "../src/db/schema.js";
import type { FrameworkSnapshot, HistoricalMapping } from "@nlistly/shared";

class HistoricalConfigurationError extends Error {}
const usage =
  "Usage: configure-historical-capability.mts --file <xlsx> [--apply --confirm-database <database>]. Preview needs no database. Apply requires explicit PostgreSQL component settings or DATABASE_URL and a verified backup; .env is never loaded.";

export function parseHistoricalConfigurationOptions(
  args: string[],
  env: Record<string, string | undefined>
) {
  let file: string | undefined;
  let apply = false;
  let confirmed: string | undefined;
  const seen = new Set<string>();
  for (let index = 0; index < args.length; index++) {
    const flag = args[index]!;
    if (seen.has(flag)) throw new HistoricalConfigurationError(usage);
    seen.add(flag);
    if (flag === "--apply") apply = true;
    else if (flag === "--file") file = args[++index];
    else if (flag === "--confirm-database") confirmed = args[++index];
    else throw new HistoricalConfigurationError(usage);
  }
  if (!file || file.startsWith("--") || (!apply && confirmed !== undefined))
    throw new HistoricalConfigurationError(usage);
  if (!apply) return { file, apply: false as const, connection: undefined };
  const targetError =
    "Apply refused: supply PostgreSQL component settings or DATABASE_URL and the exact database name through --confirm-database. Mixed settings, MySQL and URL query/fragment overrides are not accepted.";
  let connection: ReturnType<typeof postgresConnectionConfiguration>;
  try {
    connection = postgresConnectionConfiguration(env);
  } catch {
    throw new HistoricalConfigurationError(targetError);
  }
  if ("connectionString" in connection) {
    const url = new URL(connection.connectionString);
    if (
      !url.username ||
      !confirmed ||
      decodeURIComponent(url.pathname.slice(1)) !== confirmed ||
      url.search ||
      url.hash
    )
      throw new HistoricalConfigurationError(targetError);
  } else if (!confirmed || connection.database !== confirmed)
    throw new HistoricalConfigurationError(targetError);
  return { file, apply: true as const, connection };
}

export async function runHistoricalConfiguration(
  args: string[],
  env: Record<string, string | undefined>
) {
  const options = parseHistoricalConfigurationOptions(args, env);
  const bytes = readFileSync(options.file);
  const source = await readHistoricalExpectations(bytes);
  const inspection = await inspectHistoricalWorkbook(basename(options.file), bytes);
  if (!options.apply)
    return {
      mode: "preview",
      criteria: source.criteria.length,
      qualifications: source.qualifications.map((row) => row.name),
      sourceScores: source.sourceScores,
      changes:
        "Add immutable source scale, criteria/framework versions and reusable mapping; pin matching job-role benchmarks. Preserve existing assessments, awards and employee assignments.",
    };
  const [{ Pool }, { drizzle }] = await Promise.all([
    import("pg"),
    import("drizzle-orm/node-postgres"),
  ]);
  const pool = new Pool({
    ...options.connection,
    max: 2,
    connectionTimeoutMillis: 5_000,
    options: "-c timezone=UTC",
  });
  const db = drizzle(pool);
  try {
    const version = await pool.query<{ version: string }>(
      "SELECT current_setting('server_version_num') AS version"
    );
    if (!/^18\d{4}$/.test(version.rows[0]?.version ?? ""))
      throw new HistoricalConfigurationError("Historical configuration requires PostgreSQL 18.");
    const sourceHash = createHash("sha256").update(bytes).digest("hex");
    const result = await db.transaction(
      async (tx) => {
        const [control] = await tx
          .select()
          .from(organisationControl)
          .where(eq(organisationControl.id, 1))
          .for("update");
        if (!control)
          throw new HistoricalConfigurationError(
            "The installed organisation control row is required; no installation is inferred."
          );
        const [admin] = await tx
          .select()
          .from(employees)
          .where(and(eq(employees.securityRole, "admin"), eq(employees.disabled, false)))
          .orderBy(asc(employees.id))
          .limit(1);
        if (!admin)
          throw new HistoricalConfigurationError(
            "An existing active administrator custodian is required; no employee is created."
          );
        await tx
          .select({ id: employees.id })
          .from(employees)
          .where(eq(employees.id, admin.id))
          .for("update");
        const [discipline] = await tx
          .select()
          .from(disciplines)
          .where(eq(disciplines.name, "Software"))
          .for("update");
        if (!discipline)
          throw new HistoricalConfigurationError(
            "Expected the existing Software discipline; no discipline is inferred from employee data."
          );
        const now = new Date();
        now.setUTCMilliseconds(0);
        const levels = source.sourceScores.map((score) => ({
          rank: score + 1,
          label: String(score),
        }));
        const scales = await tx
          .select()
          .from(capabilityScaleVersions)
          .orderBy(asc(capabilityScaleVersions.revision))
          .for("update");
        let scale = scales.find(
          (row) => row.state === "published" && isDeepStrictEqual(row.levels, levels)
        );
        if (!scale) {
          const [inserted] = await tx
            .insert(capabilityScaleVersions)
            .values({
              revision: (scales.at(-1)?.revision ?? 0) + 1,
              state: "published",
              levels,
              publishedAt: now,
              publishedByEmployeeId: admin.id,
              createdByEmployeeId: admin.id,
            })
            .returning({ id: capabilityScaleVersions.id });
          if (!inserted)
            throw new HistoricalConfigurationError(
              "PostgreSQL did not return the inserted scale identity."
            );
          const { id } = inserted;
          scale = (
            await tx
              .select()
              .from(capabilityScaleVersions)
              .where(eq(capabilityScaleVersions.id, id))
          )[0]!;
        }
        const definitions: Array<typeof capabilityCriteria.$inferSelect> = [];
        for (const criterion of source.criteria) {
          const anchors = source.sourceScores.map((score) => ({
            rank: score + 1,
            text: `Historical worksheet score ${score}. No behavioural description was supplied in the source workbook.`,
          }));
          const [existing] = await tx
            .select()
            .from(capabilityCriteria)
            .where(
              and(
                eq(capabilityCriteria.disciplineId, discipline.id),
                eq(capabilityCriteria.code, criterion.code)
              )
            )
            .for("update");
          if (existing) {
            if (
              existing.name !== criterion.name ||
              existing.scaleVersionId !== scale.id ||
              !isDeepStrictEqual(existing.anchors, anchors)
            )
              throw new HistoricalConfigurationError(
                "A source criterion code already has a different definition; preserve it and reconcile explicitly."
              );
            definitions.push(existing);
          } else {
            const [inserted] = await tx
              .insert(capabilityCriteria)
              .values({
                disciplineId: discipline.id,
                code: criterion.code,
                name: criterion.name,
                description: `${criterion.area}. Source: Level Expectations. Historical numeric scale; no behavioural descriptions supplied.`,
                scaleVersionId: scale.id,
                anchors,
                createdByEmployeeId: admin.id,
              })
              .returning({ id: capabilityCriteria.id });
            if (!inserted)
              throw new HistoricalConfigurationError(
                "PostgreSQL did not return the inserted criterion identity."
              );
            const { id } = inserted;
            definitions.push(
              (await tx.select().from(capabilityCriteria).where(eq(capabilityCriteria.id, id)))[0]!
            );
          }
        }
        const frameworks: Array<{ id: number; competencyId: number; name: string }> = [];
        for (const qualification of source.qualifications) {
          let [competency] = await tx
            .select()
            .from(competencies)
            .where(
              and(
                eq(competencies.disciplineId, discipline.id),
                eq(competencies.name, qualification.name)
              )
            )
            .for("update");
          if (!competency) {
            const [inserted] = await tx
              .insert(competencies)
              .values({ name: qualification.name, disciplineId: discipline.id })
              .returning({ id: competencies.id });
            if (!inserted)
              throw new HistoricalConfigurationError(
                "PostgreSQL did not return the inserted qualification identity."
              );
            const { id } = inserted;
            competency = (await tx.select().from(competencies).where(eq(competencies.id, id)))[0]!;
          }
          const snapshot: FrameworkSnapshot = {
            competencyId: competency.id,
            competencyName: competency.name,
            disciplineId: discipline.id,
            disciplineName: discipline.name,
            scaleVersionId: scale.id,
            levels,
            criteria: qualification.targets.map((target) => {
              const definition = definitions.find((row) => row.code === target.code)!;
              return {
                criterionId: definition.id,
                criterionRevision: definition.revision,
                name: definition.name,
                description: definition.description,
                anchors: definition.anchors,
                targetRank: target.target + 1,
              };
            }),
          };
          const versions = await tx
            .select()
            .from(competencyFrameworkVersions)
            .where(eq(competencyFrameworkVersions.competencyId, competency.id))
            .orderBy(desc(competencyFrameworkVersions.revision))
            .for("update");
          let version = versions.find(
            (row) => row.state === "published" && isDeepStrictEqual(row.snapshot, snapshot)
          );
          if (!version) {
            const [inserted] = await tx
              .insert(competencyFrameworkVersions)
              .values({
                competencyId: competency.id,
                revision: (versions[0]?.revision ?? 0) + 1,
                state: "published",
                snapshot,
                publishedAt: now,
                publishedByEmployeeId: admin.id,
                createdByEmployeeId: admin.id,
              })
              .returning({ id: competencyFrameworkVersions.id });
            if (!inserted)
              throw new HistoricalConfigurationError(
                "PostgreSQL did not return the inserted framework identity."
              );
            const { id } = inserted;
            version = (
              await tx
                .select()
                .from(competencyFrameworkVersions)
                .where(eq(competencyFrameworkVersions.id, id))
            )[0]!;
          }
          frameworks.push({ id: version.id, competencyId: competency.id, name: competency.name });
        }
        const mapping: HistoricalMapping = {
          columns: DEFAULT_HISTORICAL_COLUMNS,
          criteria: Object.fromEntries(
            inspection.rows.map((row) => [
              row.code,
              definitions.find((definition) => definition.code === row.code)?.id ??
                definitions.find((definition) => definition.name === row.title)?.id ??
                null,
            ])
          ),
          levels: Object.fromEntries(
            source.sourceScores.map((score) => [String(score), score + 1])
          ),
          excludedCodes: [],
        };
        if (Object.values(mapping.criteria).some((value) => value === null))
          throw new HistoricalConfigurationError(
            "Unresolved source criteria; configuration was rolled back."
          );
        const name = "Software historical worksheet 0–4";
        const [profile] = await tx
          .select()
          .from(historicalCapabilityMappings)
          .where(
            and(
              eq(historicalCapabilityMappings.disciplineId, discipline.id),
              eq(historicalCapabilityMappings.name, name)
            )
          )
          .for("update");
        if (!profile)
          await tx
            .insert(historicalCapabilityMappings)
            .values({ disciplineId: discipline.id, name, mapping, updatedByEmployeeId: admin.id });
        else if (!isDeepStrictEqual(profile.mapping, mapping))
          await tx
            .update(historicalCapabilityMappings)
            .set({
              mapping,
              version: profile.version + 1,
              updatedAt: now,
              updatedByEmployeeId: admin.id,
            })
            .where(eq(historicalCapabilityMappings.id, profile.id));
        const matchingRoles = await tx
          .select()
          .from(roles)
          .where(
            inArray(
              roles.competencyId,
              frameworks.map((row) => row.competencyId)
            )
          )
          .orderBy(asc(roles.id))
          .for("update");
        let benchmarks = 0;
        for (const role of matchingRoles) {
          const framework = frameworks.find((row) => row.competencyId === role.competencyId)!;
          const [settings] = await tx
            .select()
            .from(roleCapabilitySettings)
            .where(eq(roleCapabilitySettings.roleId, role.id))
            .for("update");
          if (!settings) {
            await tx
              .insert(roleCapabilitySettings)
              .values({ roleId: role.id, analyticsBenchmarkFrameworkVersionId: framework.id });
            benchmarks++;
          } else if (settings.analyticsBenchmarkFrameworkVersionId !== framework.id) {
            await tx
              .update(roleCapabilitySettings)
              .set({
                analyticsBenchmarkFrameworkVersionId: framework.id,
                analyticsBenchmarkRevision: settings.analyticsBenchmarkRevision + 1,
                analyticsBenchmarkSettings: [],
              })
              .where(eq(roleCapabilitySettings.roleId, role.id));
            benchmarks++;
          }
        }
        await tx.insert(auditEvents).values({
          entityType: "historical_configuration",
          entityId: discipline.id,
          action: "workbook_expectations_configured",
          changedBy: "maintenance:historical-settings",
          changedByEmployeeId: admin.id,
          details: {
            sourceHash,
            scaleVersionId: scale.id,
            criterionCount: definitions.length,
            frameworkIds: frameworks.map((row) => row.id),
            benchmarkUpdates: benchmarks,
            administratorCustodian: admin.id,
            employeeAssessmentsImported: false,
          },
        });
        return {
          scaleVersionId: scale.id,
          criteria: definitions.length,
          frameworks,
          benchmarkUpdates: benchmarks,
          employeeAssessmentsImported: false,
        };
      },
      { isolationLevel: "repeatable read" }
    );
    // Independent committed readback, not the transaction's in-memory projection.
    for (const framework of result.frameworks) {
      const [stored] = await db
        .select()
        .from(competencyFrameworkVersions)
        .where(eq(competencyFrameworkVersions.id, framework.id));
      const expected = source.qualifications.find((row) => row.name === framework.name)!;
      if (
        !stored ||
        stored.snapshot.criteria.length !== source.criteria.length ||
        stored.snapshot.criteria.some(
          (criterion, index) => criterion.targetRank !== expected.targets[index]!.target + 1
        )
      )
        throw new HistoricalConfigurationError(
          "Committed expectation readback mismatch; reconcile the committed configuration before retrying."
        );
    }
    return { mode: "applied", ...result, committedTargetsVerified: true };
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  runHistoricalConfiguration(process.argv.slice(2), process.env)
    .then((result) => console.log(JSON.stringify(result)))
    .catch((error) => {
      console.error(
        error instanceof HistoricalConfigurationError
          ? error.message
          : "Historical configuration failed. No credentials, SQL or workbook contents are logged. Inspect the authorised target privately before retrying."
      );
      process.exitCode = 1;
    });
}
