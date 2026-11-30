import { and, asc, desc, eq, inArray, or, sql } from "drizzle-orm";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  hasPermission,
  type CapabilityActor,
  type HistoricalAssessmentDetail,
  type HistoricalAssessmentSummary,
  type HistoricalEmployeeResult,
  type HistoricalFilePreview,
  type HistoricalImportContext,
  type HistoricalImportRequest,
  type HistoricalFileInput,
  type HistoricalCriterionSnapshot,
  type HistoricalPreview,
  type SecurityRole,
} from "@nlistly/shared";
import { db } from "../index.js";
import { enrichFrameworkSnapshots } from "../capability/capabilitySnapshotCodes.js";
import {
  auditEvents,
  capabilityCriteria,
  competencies,
  competencyFrameworkVersions,
  disciplines,
  employeeCompetencyAwards,
  employees,
  historicalCapabilityMappings,
  historicalCompetencyAssessments,
} from "../schema.js";
import { resolveCapabilityActor } from "../../features/capability/capabilityAccess.js";
import { CapabilityError } from "../../features/capability/capabilityError.js";
import {
  inputObject,
  invalidInput,
  plainText,
  positiveInteger,
} from "../../features/capability/capabilityInput.js";
import {
  historicalMapping,
  historicalEvidenceChange,
  historicalRequest,
  prepareHistoricalFile,
  workbookContent,
} from "../../features/transfer/historicalImport.js";
import { inspectHistoricalWorkbook } from "../../features/transfer/historicalWorkbook.js";

type Database = typeof db;
type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Reader = Database | Tx;
const missing = () => new CapabilityError(404, "not_found", "Record not found");
function qualificationDecision(input: {
  choice: number | null | undefined;
  recognised: boolean;
  profileQualification: number | null;
  exactRecognised: boolean;
  revoked: boolean;
  confirmed: boolean;
  hasNewAssessment: boolean;
}): { qualification: HistoricalEmployeeResult["qualification"]; error: string | null } {
  if (
    input.choice != null &&
    input.profileQualification === input.choice &&
    !input.exactRecognised &&
    !input.revoked
  )
    return { qualification: "reconciled", error: null };
  if (input.recognised || input.choice == null) return { qualification: "unchanged", error: null };
  if (!input.revoked)
    return { qualification: input.hasNewAssessment ? "set" : "unchanged", error: null };
  if (!input.confirmed) return { qualification: "revoked_conflict", error: null };
  if (!input.hasNewAssessment)
    return {
      qualification: "revoked_conflict",
      error:
        "Re-awarding requires a new assessment for the selected qualification. Duplicate assessments cannot reinstate revoked recognition.",
    };
  return { qualification: "reawarded", error: null };
}
async function actorFrom(connection: Reader, username: string): Promise<CapabilityActor> {
  return resolveCapabilityActor(username, async () => {
    const [row] = await connection.select().from(employees).where(eq(employees.namecode, username));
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
function importer(actor: CapabilityActor, scope: { leadEmployeeId: number | null } | undefined) {
  if (
    !scope ||
    (!hasPermission(actor.securityRole, "import:historical-assessments") &&
      scope.leadEmployeeId !== actor.employeeId)
  )
    throw new CapabilityError(
      403,
      "historical_import_denied",
      "Import requires the current discipline lead or an administrator."
    );
}
const safeMessage = (error: unknown) =>
  error instanceof CapabilityError
    ? error.message
    : "Import failed; no changes for this employee were saved.";
const evidenceKey = (file: HistoricalFileInput) =>
  "evidence:" +
  createHash("sha256")
    .update(
      JSON.stringify([file.employeeId, file.filename, file.frameworkVersionId, file.assessmentDate])
    )
    .digest("hex");
export type HistoricalCapabilityStore = ReturnType<typeof createHistoricalCapabilityStore>;
function revokedFingerprint(
  awards: Array<{ id: number; competencyId: number; version: number; revokedAt: Date | null }>,
  choice: number | null | undefined
) {
  return createHash("sha256")
    .update(
      JSON.stringify(
        awards
          .filter((award) => award.revokedAt && award.competencyId === choice)
          .sort((a, b) => a.id - b.id)
          .map((award) => [award.id, award.version])
      )
    )
    .digest("hex");
}
export function createHistoricalCapabilityStore(database: Database = db) {
  const secret = randomBytes(32);
  const signature = (
    data: HistoricalImportRequest,
    username: string,
    issued: string,
    reawardState?: string
  ) =>
    createHmac("sha256", secret)
      .update(JSON.stringify({ data, username, issued, reawardState }))
      .digest("hex");
  function verifyToken(data: HistoricalImportRequest, token: unknown, username: string) {
    if (
      typeof token !== "string" ||
      token.length > 8192 ||
      !/^[0-9]{13}[.][a-f0-9]{64}([.][A-Za-z0-9_-]+)?$/.test(token)
    )
      throw new CapabilityError(409, "preview_required", "Recheck the batch before importing.");
    const [issued, hash, reawardState] = token.split(".") as [string, string, string?];
    if (
      Date.now() - Number(issued) > 15 * 60 * 1000 ||
      Number(issued) > Date.now() ||
      !timingSafeEqual(
        Buffer.from(hash),
        Buffer.from(signature(data, username, issued, reawardState))
      )
    )
      throw new CapabilityError(
        409,
        "preview_changed",
        "The preview expired or the batch changed. Recheck before importing."
      );
    return (
      reawardState ? JSON.parse(Buffer.from(reawardState, "base64url").toString("utf8")) : {}
    ) as Record<string, string>;
  }
  async function context(username: string): Promise<HistoricalImportContext> {
    const actor = await actorFrom(database, username);
    const scope = await database
      .select()
      .from(disciplines)
      .where(
        hasPermission(actor.securityRole, "import:historical-assessments")
          ? undefined
          : eq(disciplines.leadEmployeeId, actor.employeeId)
      )
      .orderBy(asc(disciplines.id));
    if (!scope.length)
      return { canImport: false, disciplines: [], frameworks: [], criteria: [], profiles: [] };
    const ids = scope.map((row) => row.id);
    const definitions = await database
      .select({
        id: competencyFrameworkVersions.id,
        revision: competencyFrameworkVersions.revision,
        snapshot: competencyFrameworkVersions.snapshot,
      })
      .from(competencyFrameworkVersions)
      .innerJoin(competencies, eq(competencies.id, competencyFrameworkVersions.competencyId))
      .where(
        and(
          inArray(competencies.disciplineId, ids),
          eq(competencyFrameworkVersions.state, "published")
        )
      )
      .orderBy(desc(competencyFrameworkVersions.revision));
    const criteria = await database
      .select({
        id: capabilityCriteria.id,
        code: capabilityCriteria.code,
        name: capabilityCriteria.name,
        disciplineId: capabilityCriteria.disciplineId,
        scaleVersionId: capabilityCriteria.scaleVersionId,
        archivedAt: capabilityCriteria.archivedAt,
      })
      .from(capabilityCriteria)
      .where(inArray(capabilityCriteria.disciplineId, ids));
    const profiles = await database
      .select()
      .from(historicalCapabilityMappings)
      .where(inArray(historicalCapabilityMappings.disciplineId, ids));
    const snapshots = await enrichFrameworkSnapshots(
      database,
      definitions.map((row) => row.snapshot)
    );
    return {
      canImport: true,
      disciplines: scope.map((row) => ({ id: row.id, name: row.name })),
      frameworks: definitions.map((row, index) => ({ ...row, snapshot: snapshots[index]! })),
      criteria: criteria.map((row) => ({
        ...row,
        archivedAt: row.archivedAt?.toISOString() ?? null,
      })),
      profiles: profiles.map((row) => ({
        id: row.id,
        name: row.name,
        disciplineId: row.disciplineId,
        version: row.version,
        mapping: row.mapping,
      })),
    };
  }
  async function inspect(
    filename: string,
    content: unknown,
    username: string,
    columns?: Parameters<typeof inspectHistoricalWorkbook>[2]
  ) {
    const access = await context(username);
    if (!access.canImport)
      throw new CapabilityError(403, "historical_import_denied", "Import authority required.");
    return inspectHistoricalWorkbook(filename, workbookContent(content), columns);
  }
  async function prepare(connection: Reader, data: HistoricalImportRequest, username: string) {
    const actor = await actorFrom(connection, username);
    const previews: HistoricalFilePreview[] = [];
    const prepared: Array<ReturnType<typeof prepareHistoricalFile>> = [];
    const seen = new Map<string, string>();
    for (const file of data.files) {
      const base: HistoricalFilePreview = {
        filename: file.filename,
        employeeId: file.employeeId,
        competencyId: 0,
        assessmentDate: file.assessmentDate,
        status: "invalid",
        contentHash: "",
        errors: [],
        warnings: [],
        criteria: 0,
      };
      try {
        const [framework] = await connection
          .select()
          .from(competencyFrameworkVersions)
          .where(eq(competencyFrameworkVersions.id, file.frameworkVersionId));
        if (!framework || framework.state !== "published")
          throw new CapabilityError(
            400,
            "framework_required",
            "Select a published historical framework."
          );
        const [scope] = await connection
          .select()
          .from(disciplines)
          .where(eq(disciplines.id, framework.snapshot.disciplineId));
        importer(actor, scope);
        const [subject] = await connection
          .select({ id: employees.id })
          .from(employees)
          .where(eq(employees.id, file.employeeId));
        if (!subject)
          throw new CapabilityError(400, "employee_required", "Select an existing employee.");
        if (file.assessorEmployeeId !== null) {
          const [assessor] = await connection
            .select({ id: employees.id })
            .from(employees)
            .where(eq(employees.id, file.assessorEmployeeId));
          if (!assessor || assessor.id === subject.id)
            throw new CapabilityError(
              400,
              "assessor_required",
              "Select a different existing employee as the original assessor, or retain unverified source text."
            );
        }
        const inspection = await inspectHistoricalWorkbook(
          file.filename,
          workbookContent(file.content),
          file.mapping.columns
        );
        const key = JSON.stringify([file.employeeId, framework.competencyId, file.assessmentDate]);
        const [existing] = await connection
          .select()
          .from(historicalCompetencyAssessments)
          .where(
            and(
              eq(historicalCompetencyAssessments.employeeId, file.employeeId),
              eq(historicalCompetencyAssessments.competencyId, framework.competencyId),
              eq(historicalCompetencyAssessments.assessmentDate, file.assessmentDate)
            )
          );
        const mappedIds = [
          ...new Set(
            inspection.rows
              .filter((row) => !file.mapping.excludedCodes.includes(row.code))
              .map((row) => file.mapping.criteria[row.code])
              .filter(
                (id): id is number =>
                  id != null &&
                  !framework.snapshot.criteria.some((criterion) => criterion.criterionId === id)
              )
          ),
        ];
        const definitions = mappedIds.length
          ? await connection
              .select()
              .from(capabilityCriteria)
              .where(inArray(capabilityCriteria.id, mappedIds))
          : [];
        const extra: HistoricalCriterionSnapshot[] = mappedIds.flatMap((id) => {
          const retained = existing?.sourceRows.find(
            (row) => row.mappedCriterion?.criterionId === id
          )?.mappedCriterion;
          if (retained) return [retained];
          const row = definitions.find(
            (row) =>
              row.id === id &&
              row.disciplineId === framework.snapshot.disciplineId &&
              row.scaleVersionId === framework.snapshot.scaleVersionId &&
              row.archivedAt === null
          );
          return row
            ? [
                {
                  criterionId: row.id,
                  criterionRevision: row.revision,
                  code: row.code,
                  name: row.name,
                  description: row.description,
                  anchors: row.anchors,
                },
              ]
            : [];
        });
        const value = prepareHistoricalFile(inspection, file, framework.snapshot, extra);
        const seenHash = seen.get(key);
        const status = existing
          ? historicalEvidenceChange(existing, value)
          : seenHash
            ? seenHash === value.contentHash
              ? "duplicate"
              : "conflict"
            : "new";
        if (status === "conflict" || (seenHash && seenHash !== value.contentHash))
          throw new CapabilityError(
            409,
            "historical_conflict",
            "A different assessment already exists for this employee, qualification and date. Existing history cannot be overwritten."
          );
        seen.set(key, value.contentHash);
        Object.assign(base, {
          competencyId: framework.competencyId,
          contentHash: value.contentHash,
          status,
          warnings: [
            ...inspection.warnings,
            ...inspection.rows
              .filter(
                (row) => file.mapping.excludedCodes.includes(row.code) && row.assessorScore !== null
              )
              .map(
                (row) =>
                  `${row.code}: excluded assessor evidence will not contribute to development baselines.`
              ),
            ...(status === "supplement"
              ? [
                  "Adds previously omitted evidence from the original workbook. Retained ratings and recognition are unchanged.",
                ]
              : []),
          ],
          criteria: value.assessorAnswers.length,
        });
        prepared.push(value);
      } catch (error) {
        if (!(error instanceof CapabilityError)) throw error;
        base.errors.push(error.message);
      }
      previews.push(base);
    }
    return { previews, prepared, actor };
  }
  function employeesPreview(
    data: HistoricalImportRequest,
    files: HistoricalFilePreview[]
  ): HistoricalEmployeeResult[] {
    return [...new Set(data.files.map((file) => file.employeeId))].map((employeeId) => {
      const selected = files.filter((file) => file.employeeId === employeeId);
      const errors = selected.flatMap((file) => file.errors);
      return {
        employeeId,
        status: errors.length ? "invalid" : "imported",
        imported: selected.filter((file) => file.status === "new").length,
        skipped: selected.filter((file) => file.status === "duplicate").length,
        ...(selected.some((file) => file.status === "supplement")
          ? { supplemented: selected.filter((file) => file.status === "supplement").length }
          : {}),
        qualification: "unchanged",
        errors,
      };
    });
  }
  const historyAccess = (employeeId: number) =>
    or(
      eq(historicalCompetencyAssessments.employeeId, employeeId),
      eq(historicalCompetencyAssessments.assessorEmployeeId, employeeId),
      eq(disciplines.leadEmployeeId, employeeId)
    );
  const summaries = async (
    connection: Reader,
    username: string,
    id: number
  ): Promise<
    Array<
      HistoricalAssessmentSummary & {
        record: typeof historicalCompetencyAssessments.$inferSelect;
        snapshot: (typeof competencyFrameworkVersions.$inferSelect)["snapshot"];
      }
    >
  > => {
    const actor = await actorFrom(connection, username);
    const rows = await connection
      .select({
        record: historicalCompetencyAssessments,
        snapshot: competencyFrameworkVersions.snapshot,
        firstName: employees.firstName,
        lastName: employees.lastName,
      })
      .from(historicalCompetencyAssessments)
      .innerJoin(employees, eq(employees.id, historicalCompetencyAssessments.employeeId))
      .innerJoin(
        competencyFrameworkVersions,
        eq(competencyFrameworkVersions.id, historicalCompetencyAssessments.frameworkVersionId)
      )
      .innerJoin(competencies, eq(competencies.id, historicalCompetencyAssessments.competencyId))
      .innerJoin(disciplines, eq(disciplines.id, competencies.disciplineId))
      .where(and(eq(historicalCompetencyAssessments.id, id), historyAccess(actor.employeeId)))
      .orderBy(
        desc(historicalCompetencyAssessments.assessmentDate),
        desc(historicalCompetencyAssessments.id)
      );
    return rows.map(({ record, snapshot, firstName, lastName }) => ({
      id: record.id,
      employeeId: record.employeeId,
      employeeName: `${firstName} ${lastName}`,
      competencyId: record.competencyId,
      competencyName: snapshot.competencyName,
      disciplineName: snapshot.disciplineName,
      assessmentDate: record.assessmentDate,
      assessorName:
        record.assessorLabel ||
        (record.assessorEmployeeId === null
          ? "Unknown (unverified)"
          : "Verified original assessor"),
      assessorVerified: record.assessorEmployeeId !== null,
      importedAt: record.importedAt.toISOString(),
      record,
      snapshot,
    }));
  };
  return {
    context,
    inspect,
    async matchEmployee(namecode: string, username: string) {
      const access = await context(username);
      if (!access.canImport) throw missing();
      const name = plainText(namecode, 50, true);
      // Exact case-only identity, not collation-driven accent aliases or broad personnel search.
      const rows = await database
        .select({
          id: employees.id,
          firstName: employees.firstName,
          lastName: employees.lastName,
          namecode: employees.namecode,
        })
        .from(employees)
        .where(eq(employees.namecode, name))
        .limit(2);
      return rows
        .filter((row) => row.namecode?.toLowerCase() === name.toLowerCase())
        .map((row) => ({ id: row.id, name: `${row.firstName} ${row.lastName}` }));
    },
    async saveProfile(value: unknown, username: string) {
      const body = inputObject(value, ["id", "version", "disciplineId", "name", "mapping"]);
      const disciplineId = positiveInteger(body.disciplineId);
      const mapping = historicalMapping(body.mapping);
      const name = plainText(body.name, 100, true);
      return database.transaction(
        async (tx) => {
          const initial = await actorFrom(tx, username);
          await tx
            .select({ id: employees.id })
            .from(employees)
            .where(eq(employees.id, initial.employeeId))
            .for("update");
          const actor = await actorFrom(tx, username);
          const [scope] = await tx
            .select()
            .from(disciplines)
            .where(eq(disciplines.id, disciplineId))
            .for("update");
          importer(actor, scope);
          const mappedIds = Object.values(mapping.criteria).filter(
            (id): id is number => id !== null
          );
          const definitions = mappedIds.length
            ? await tx
                .select()
                .from(capabilityCriteria)
                .where(inArray(capabilityCriteria.id, mappedIds))
            : [];
          if (
            mappedIds.some(
              (id) => !definitions.some((row) => row.id === id && row.disciplineId === disciplineId)
            )
          )
            return invalidInput();
          if (body.id !== null) {
            const id = positiveInteger(body.id);
            const [row] = await tx
              .select()
              .from(historicalCapabilityMappings)
              .where(
                and(
                  eq(historicalCapabilityMappings.id, id),
                  eq(historicalCapabilityMappings.disciplineId, disciplineId)
                )
              )
              .for("update");
            if (!row) throw missing();
            if (row.version !== positiveInteger(body.version))
              throw new CapabilityError(
                409,
                "mapping_changed",
                "Refresh the saved mapping before updating it."
              );
            await tx
              .update(historicalCapabilityMappings)
              .set({
                name,
                mapping,
                version: row.version + 1,
                updatedAt: new Date(),
                updatedByEmployeeId: actor.employeeId,
              })
              .where(eq(historicalCapabilityMappings.id, id));
          } else
            await tx
              .insert(historicalCapabilityMappings)
              .values({ disciplineId, name, mapping, updatedByEmployeeId: actor.employeeId });
          await tx.insert(auditEvents).values({
            entityType: "historical_mapping",
            entityId: disciplineId,
            action: "mapping_saved",
            changedBy: username,
            changedByEmployeeId: actor.employeeId,
            details: { disciplineId },
          });
          return { saved: true };
        },
        { isolationLevel: "read committed" }
      );
    },
    async preview(value: unknown, username: string): Promise<HistoricalPreview> {
      const data = historicalRequest(value);
      const { previews, prepared } = await prepare(database, data, username);
      const groups = employeesPreview(data, previews);
      const reawardState: Record<string, string> = {};
      for (const value of prepared) reawardState[evidenceKey(value.input)] = value.contentHash;
      for (const group of groups) {
        const awards = await database
          .select()
          .from(employeeCompetencyAwards)
          .where(eq(employeeCompetencyAwards.employeeId, group.employeeId));
        const [subject] = await database
          .select({ competencyId: employees.competencyId })
          .from(employees)
          .where(eq(employees.id, group.employeeId));
        const choice = data.backfill[String(group.employeeId)];
        const recognised =
          awards.some((award) => !award.revokedAt) || subject?.competencyId != null;
        if (!recognised && choice === null) {
          group.errors.push(
            "Select the confirmed historical qualification: this employee has no recorded qualification to retain."
          );
          group.status = "invalid";
        }
        if (
          choice !== null &&
          !previews.some(
            (file) =>
              file.employeeId === group.employeeId &&
              file.competencyId === choice &&
              file.status !== "invalid"
          )
        ) {
          group.errors.push(
            "Choose one historical qualification from the selected assessments, or explicitly leave recognition unchanged."
          );
          group.status = "invalid";
        }
        const decision = qualificationDecision({
          choice,
          recognised,
          profileQualification: subject?.competencyId ?? null,
          exactRecognised: awards.some(
            (award) => !award.revokedAt && award.competencyId === choice
          ),
          revoked: awards.some((award) => award.revokedAt && award.competencyId === choice),
          confirmed: choice != null && data.reaward?.[String(group.employeeId)] === choice,
          hasNewAssessment: previews.some(
            (file) =>
              file.employeeId === group.employeeId &&
              file.competencyId === choice &&
              file.status === "new"
          ),
        });
        group.qualification = decision.qualification;
        if (decision.qualification === "reawarded")
          reawardState[String(group.employeeId)] = revokedFingerprint(awards, choice);
        if (decision.error) {
          group.errors.push(decision.error);
          group.status = "invalid";
        }
      }
      const issued = String(Date.now());
      const encoded = Object.keys(reawardState).length
        ? Buffer.from(JSON.stringify(reawardState)).toString("base64url")
        : undefined;
      return {
        files: previews,
        employees: groups,
        token: `${issued}.${signature(data, username, issued, encoded)}${encoded ? `.${encoded}` : ""}`,
      };
    },
    async importBatch(
      value: unknown,
      token: unknown,
      username: string
    ): Promise<HistoricalEmployeeResult[]> {
      const data = historicalRequest(value);
      const checkedReawards = verifyToken(data, token, username);
      const results: HistoricalEmployeeResult[] = [];
      for (const employeeId of [...new Set(data.files.map((file) => file.employeeId))]) {
        const selected: HistoricalImportRequest = {
          files: data.files.filter((file) => file.employeeId === employeeId),
          backfill: { [employeeId]: data.backfill[String(employeeId)]! },
          reaward:
            data.reaward?.[String(employeeId)] === undefined
              ? {}
              : { [employeeId]: data.reaward[String(employeeId)]! },
        };
        try {
          results.push(
            await database.transaction(
              async (tx) => {
                const initial = await actorFrom(tx, username);
                const ids = [
                  ...new Set([
                    initial.employeeId,
                    employeeId,
                    ...selected.files
                      .map((file) => file.assessorEmployeeId)
                      .filter((id): id is number => id !== null),
                  ]),
                ].sort((a, b) => a - b);
                const people = await tx
                  .select()
                  .from(employees)
                  .where(inArray(employees.id, ids))
                  .orderBy(asc(employees.id))
                  .for("update");
                const actor = await actorFrom(tx, username);
                const frameworks = await tx
                  .select()
                  .from(competencyFrameworkVersions)
                  .where(
                    inArray(
                      competencyFrameworkVersions.id,
                      selected.files.map((file) => file.frameworkVersionId)
                    )
                  );
                const disciplineIds = [
                  ...new Set(frameworks.map((row) => row.snapshot.disciplineId)),
                ].sort((a, b) => a - b);
                if (disciplineIds.length) {
                  const scopes = await tx
                    .select()
                    .from(disciplines)
                    .where(inArray(disciplines.id, disciplineIds))
                    .orderBy(asc(disciplines.id))
                    .for("update");
                  for (const scope of scopes) importer(actor, scope);
                }
                if (frameworks.length) {
                  await tx
                    .select({ id: competencies.id })
                    .from(competencies)
                    .where(
                      inArray(
                        competencies.id,
                        frameworks.map((row) => row.competencyId)
                      )
                    )
                    .orderBy(asc(competencies.id))
                    .for("update");
                  await tx
                    .select({ id: competencyFrameworkVersions.id })
                    .from(competencyFrameworkVersions)
                    .where(
                      inArray(
                        competencyFrameworkVersions.id,
                        frameworks.map((row) => row.id)
                      )
                    )
                    .orderBy(asc(competencyFrameworkVersions.id))
                    .for("share");
                }
                const { previews, prepared } = await prepare(tx, selected, username);
                const errors = previews.flatMap((file) => file.errors);
                if (errors.length)
                  throw new CapabilityError(409, "invalid_employee_import", errors.join(" "));
                if (
                  prepared.some(
                    (value) => checkedReawards[evidenceKey(value.input)] !== value.contentHash
                  )
                )
                  throw new CapabilityError(
                    409,
                    "preview_changed",
                    "Criterion definitions changed after preview. Recheck the import."
                  );
                const awards = await tx
                  .select()
                  .from(employeeCompetencyAwards)
                  .where(eq(employeeCompetencyAwards.employeeId, employeeId))
                  .orderBy(asc(employeeCompetencyAwards.id))
                  .for("update");
                const choice = selected.backfill[String(employeeId)];
                if (
                  choice !== null &&
                  !prepared.some((file) => file.framework.competencyId === choice)
                )
                  throw new CapabilityError(
                    400,
                    "qualification_required",
                    "Select a backfill qualification from this employee's historical assessments."
                  );
                const subject = people.find((row) => row.id === employeeId);
                if (!subject) throw missing();
                const recognised =
                  awards.some((award) => !award.revokedAt) || subject.competencyId !== null;
                if (!recognised && choice === null)
                  throw new CapabilityError(
                    400,
                    "qualification_required",
                    "Select the confirmed historical qualification: this employee has no recorded qualification to retain."
                  );
                const decision = qualificationDecision({
                  choice,
                  recognised,
                  profileQualification: subject.competencyId,
                  exactRecognised: awards.some(
                    (award) => !award.revokedAt && award.competencyId === choice
                  ),
                  revoked: awards.some((award) => award.revokedAt && award.competencyId === choice),
                  confirmed: choice != null && selected.reaward?.[String(employeeId)] === choice,
                  hasNewAssessment: previews.some(
                    (file) => file.competencyId === choice && file.status === "new"
                  ),
                });
                if (decision.error)
                  throw new CapabilityError(409, "new_assessment_required", decision.error);
                const { qualification } = decision;
                if (
                  qualification === "reawarded" &&
                  checkedReawards[String(employeeId)] !== revokedFingerprint(awards, choice)
                )
                  throw new CapabilityError(
                    409,
                    "preview_changed",
                    "Recognition changed after the preview. Recheck and confirm the re-award before importing."
                  );
                let imported = 0;
                let skipped = 0;
                let supplemented = 0;
                const sources = new Map<number, { id: number; date: string }>();
                const newSources = new Map<number, { id: number; date: string }>();
                for (const value of prepared) {
                  const [existing] = await tx
                    .select()
                    .from(historicalCompetencyAssessments)
                    .where(
                      and(
                        eq(historicalCompetencyAssessments.employeeId, employeeId),
                        eq(
                          historicalCompetencyAssessments.competencyId,
                          value.framework.competencyId
                        ),
                        eq(
                          historicalCompetencyAssessments.assessmentDate,
                          value.input.assessmentDate
                        )
                      )
                    )
                    .for("update");
                  let id: number;
                  if (existing) {
                    const change = historicalEvidenceChange(existing, value);
                    if (change === "conflict")
                      throw new CapabilityError(
                        409,
                        "historical_conflict",
                        "Conflicting historical assessment; no employee changes were saved."
                      );
                    id = existing.id;
                    if (change === "supplement") {
                      await tx
                        .update(historicalCompetencyAssessments)
                        .set({
                          selfAnswers: value.selfAnswers,
                          assessorAnswers: value.assessorAnswers,
                          sourceRows: value.sourceRows,
                          contentHash: value.contentHash,
                        })
                        .where(eq(historicalCompetencyAssessments.id, id));
                      supplemented++;
                      await tx.insert(auditEvents).values({
                        entityType: "historical_assessment",
                        entityId: id,
                        action: "historical_evidence_supplemented",
                        changedBy: username,
                        changedByEmployeeId: actor.employeeId,
                        details: {
                          employeeId,
                          competencyId: value.framework.competencyId,
                          addedCriteria:
                            value.assessorAnswers.length - existing.assessorAnswers.length,
                          previousContentHash: existing.contentHash,
                          contentHash: value.contentHash,
                        },
                      });
                    } else skipped++;
                  } else {
                    const [{ id: newId }] = await tx
                      .insert(historicalCompetencyAssessments)
                      .values({
                        employeeId,
                        competencyId: value.framework.competencyId,
                        frameworkVersionId: value.input.frameworkVersionId,
                        assessmentDate: value.input.assessmentDate,
                        assessorEmployeeId: value.input.assessorEmployeeId,
                        assessorLabel:
                          value.input.assessorEmployeeId === null
                            ? value.input.assessorLabel || "Unknown (unverified)"
                            : `${people.find((person) => person.id === value.input.assessorEmployeeId)!.firstName} ${people.find((person) => person.id === value.input.assessorEmployeeId)!.lastName}`,
                        sourceFilename: value.inspection.filename,
                        fileHash: value.inspection.fileHash,
                        contentHash: value.contentHash,
                        sourceQualification: value.inspection.suggestedQualification,
                        selfAnswers: value.selfAnswers,
                        assessorAnswers: value.assessorAnswers,
                        sourceRows: value.sourceRows,
                        importedByEmployeeId: actor.employeeId,
                      })
                      .returning({ id: historicalCompetencyAssessments.id });
                    id = newId;
                    const previousNew = newSources.get(value.framework.competencyId);
                    if (!previousNew || previousNew.date < value.input.assessmentDate)
                      newSources.set(value.framework.competencyId, {
                        id,
                        date: value.input.assessmentDate,
                      });
                    imported++;
                    await tx.insert(auditEvents).values({
                      entityType: "historical_assessment",
                      entityId: id,
                      action: "historical_imported",
                      changedBy: username,
                      changedByEmployeeId: actor.employeeId,
                      details: {
                        employeeId,
                        competencyId: value.framework.competencyId,
                        assessmentDate: value.input.assessmentDate,
                        criteria: value.assessorAnswers.length,
                      },
                    });
                  }
                  const previous = sources.get(value.framework.competencyId);
                  if (!previous || previous.date < value.input.assessmentDate)
                    sources.set(value.framework.competencyId, {
                      id,
                      date: value.input.assessmentDate,
                    });
                }
                if (
                  qualification === "set" ||
                  qualification === "reawarded" ||
                  qualification === "reconciled"
                ) {
                  const source = (qualification === "reawarded" ? newSources : sources).get(
                    choice!
                  );
                  if (!source) throw missing();
                  await tx.insert(employeeCompetencyAwards).values({
                    employeeId,
                    competencyId: choice!,
                    reviewId: null,
                    historicalAssessmentId: source.id,
                    awardedAt: new Date(`${source.date}T00:00:00Z`),
                    awardedByEmployeeId: actor.employeeId,
                    createdByEmployeeId: actor.employeeId,
                  });
                  if (qualification !== "reconciled")
                    await tx
                      .update(employees)
                      .set({ competencyId: choice! })
                      .where(eq(employees.id, employeeId));
                  await tx.insert(auditEvents).values({
                    entityType: "competency_award",
                    entityId: employeeId,
                    action:
                      qualification === "reawarded"
                        ? "historical_qualification_reawarded"
                        : qualification === "reconciled"
                          ? "historical_qualification_reconciled"
                          : "historical_qualification_recorded",
                    changedBy: username,
                    changedByEmployeeId: actor.employeeId,
                    details: {
                      employeeId,
                      competencyId: choice,
                      historicalAssessmentId: source.id,
                      ...(qualification === "reawarded"
                        ? {
                            previousAwardIds: awards
                              .filter((award) => award.revokedAt && award.competencyId === choice)
                              .map((award) => award.id),
                          }
                        : {}),
                    },
                  });
                }
                return {
                  employeeId,
                  status: "imported",
                  imported,
                  skipped,
                  ...(supplemented ? { supplemented } : {}),
                  qualification,
                  errors: [],
                };
              },
              { isolationLevel: "read committed" }
            )
          );
        } catch (error) {
          results.push({
            employeeId,
            status: "invalid",
            imported: 0,
            skipped: 0,
            qualification: "unchanged",
            errors: [safeMessage(error)],
          });
        }
      }
      return results;
    },
    async list(username: string): Promise<HistoricalAssessmentSummary[]> {
      const actor = await actorFrom(database, username);
      const rows = await database
        .select({
          id: historicalCompetencyAssessments.id,
          employeeId: historicalCompetencyAssessments.employeeId,
          competencyId: historicalCompetencyAssessments.competencyId,
          competencyName: sql<string>`${competencyFrameworkVersions.snapshot} ->> 'competencyName'`,
          disciplineName: sql<string>`${competencyFrameworkVersions.snapshot} ->> 'disciplineName'`,
          assessmentDate: historicalCompetencyAssessments.assessmentDate,
          assessorLabel: historicalCompetencyAssessments.assessorLabel,
          assessorEmployeeId: historicalCompetencyAssessments.assessorEmployeeId,
          importedAt: historicalCompetencyAssessments.importedAt,
          firstName: employees.firstName,
          lastName: employees.lastName,
        })
        .from(historicalCompetencyAssessments)
        .innerJoin(employees, eq(employees.id, historicalCompetencyAssessments.employeeId))
        .innerJoin(
          competencyFrameworkVersions,
          eq(competencyFrameworkVersions.id, historicalCompetencyAssessments.frameworkVersionId)
        )
        .innerJoin(competencies, eq(competencies.id, historicalCompetencyAssessments.competencyId))
        .innerJoin(disciplines, eq(disciplines.id, competencies.disciplineId))
        .where(historyAccess(actor.employeeId))
        .orderBy(
          desc(historicalCompetencyAssessments.assessmentDate),
          desc(historicalCompetencyAssessments.id)
        );
      return rows.map(
        ({ firstName, lastName, assessorLabel, assessorEmployeeId, importedAt, ...row }) => ({
          ...row,
          employeeName: `${firstName} ${lastName}`,
          assessorName:
            assessorLabel ||
            (assessorEmployeeId === null ? "Unknown (unverified)" : "Verified original assessor"),
          assessorVerified: assessorEmployeeId !== null,
          importedAt: importedAt.toISOString(),
        })
      );
    },
    async get(id: number, username: string): Promise<HistoricalAssessmentDetail> {
      const [row] = await summaries(database, username, id);
      if (!row) throw missing();
      const { record, snapshot, ...summary } = row;
      const [displaySnapshot] = await enrichFrameworkSnapshots(database, [snapshot]);
      return {
        ...summary,
        frameworkVersionId: record.frameworkVersionId,
        framework: displaySnapshot!,
        sourceFilename: record.sourceFilename,
        sourceQualification: record.sourceQualification,
        selfAnswers: record.selfAnswers,
        assessorAnswers: record.assessorAnswers,
        sourceRows: record.sourceRows,
      };
    },
  };
}
