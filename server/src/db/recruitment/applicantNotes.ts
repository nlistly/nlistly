import {
  currentOperationalScope,
  operationalApplicationPredicate,
  operationalTransaction,
} from "../scope/operationalScope.js";
import { and, asc, eq } from "drizzle-orm";
import type { ApplicantNote } from "@nlistly/shared";
import { applicantNotes, employees, rarApplicants } from "../schema.js";
import { db } from "../index.js";

/** Author-only writes are authorised against the locked row, not a route preflight. */
export type NoteWriteResult =
  { outcome: "ok"; note: ApplicantNote } | { outcome: "not_found" } | { outcome: "forbidden" };

export type NoteDeleteResult =
  { outcome: "ok" } | { outcome: "not_found" } | { outcome: "forbidden" };

export type ApplicantNoteStore = {
  list: (applicantId: number) => Promise<ApplicantNote[]>;
  create: (
    applicantId: number,
    body: string,
    username: string
  ) => Promise<ApplicantNote | undefined>;
  update: (id: number, body: string, username: string) => Promise<NoteWriteResult>;
  remove: (id: number, username: string) => Promise<NoteDeleteResult>;
  clearForApplicant: (applicantId: number) => Promise<void>;
};

/** Display names follow the referenced employee, never a mutable account key. */
function authorName(firstName: string | null, lastName: string | null, employeeId: number): string {
  const full = [firstName, lastName].filter((part) => part && part.trim().length > 0).join(" ");
  return full.length > 0 ? full : `Employee #${employeeId}`;
}

const toIso = (value: Date | null) => (value ? value.toISOString() : null);

export function createApplicantNoteStore(database = db): ApplicantNoteStore {
  async function readOne(
    id: number,
    db: Pick<typeof import("../index.js").db, "select"> = database
  ): Promise<ApplicantNote | undefined> {
    const [row] = await db
      .select({
        id: applicantNotes.id,
        applicantId: applicantNotes.rarApplicantId,
        body: applicantNotes.body,
        employeeId: applicantNotes.employeeId,
        createdAt: applicantNotes.createdAt,
        editedAt: applicantNotes.editedAt,
        firstName: employees.firstName,
        lastName: employees.lastName,
      })
      .from(applicantNotes)
      .leftJoin(employees, eq(employees.id, applicantNotes.employeeId))
      .where(
        and(
          eq(applicantNotes.id, id),
          operationalApplicationPredicate(applicantNotes.rarApplicantId)
        )
      );

    if (!row) return undefined;
    return {
      id: row.id,
      applicantId: row.applicantId,
      body: row.body,
      employeeId: row.employeeId,
      authorName: authorName(row.firstName, row.lastName, row.employeeId),
      createdAt: row.createdAt.toISOString(),
      editedAt: toIso(row.editedAt),
    };
  }

  return {
    async list(applicantId) {
      const rows = await database
        .select({
          id: applicantNotes.id,
          applicantId: applicantNotes.rarApplicantId,
          body: applicantNotes.body,
          employeeId: applicantNotes.employeeId,
          createdAt: applicantNotes.createdAt,
          editedAt: applicantNotes.editedAt,
          firstName: employees.firstName,
          lastName: employees.lastName,
        })
        .from(applicantNotes)
        .leftJoin(employees, eq(employees.id, applicantNotes.employeeId))
        .where(
          and(
            eq(applicantNotes.rarApplicantId, applicantId),
            operationalApplicationPredicate(applicantNotes.rarApplicantId)
          )
        )
        .orderBy(asc(applicantNotes.id));

      return rows.map((row) => ({
        id: row.id,
        applicantId: row.applicantId,
        body: row.body,
        employeeId: row.employeeId,
        authorName: authorName(row.firstName, row.lastName, row.employeeId),
        createdAt: row.createdAt.toISOString(),
        editedAt: toIso(row.editedAt),
      }));
    },

    async create(applicantId, body, username) {
      return operationalTransaction(database, username, "manage:applicants", async (db) => {
        const [applicant] = await db
          .select({ id: rarApplicants.id })
          .from(rarApplicants)
          .where(and(eq(rarApplicants.id, applicantId), operationalApplicationPredicate()))
          .for("update");
        if (!applicant) return undefined;

        const [result] = await db
          .insert(applicantNotes)
          .values({
            rarApplicantId: applicantId,
            body,
            employeeId: currentOperationalScope()!.actorEmployeeId,
          })
          .returning({ id: applicantNotes.id });
        const id = result.id;

        return readOne(id, db);
      });
    },

    async update(id, body, username) {
      return operationalTransaction(database, username, "manage:applicants", async (db) => {
        const [existing] = await db
          .select({ employeeId: applicantNotes.employeeId })
          .from(applicantNotes)
          .where(
            and(
              eq(applicantNotes.id, id),
              operationalApplicationPredicate(applicantNotes.rarApplicantId)
            )
          )
          .for("update");
        if (!existing) return { outcome: "not_found" };
        if (existing.employeeId !== currentOperationalScope()?.actorEmployeeId)
          return { outcome: "forbidden" };

        await db
          .update(applicantNotes)
          .set({ body, editedAt: new Date() })
          .where(
            and(
              eq(applicantNotes.id, id),
              operationalApplicationPredicate(applicantNotes.rarApplicantId)
            )
          );
        const note = await readOne(id, db);
        return note ? { outcome: "ok", note } : { outcome: "not_found" };
      });
    },

    async remove(id, username) {
      return operationalTransaction(database, username, "manage:applicants", async (db) => {
        const [existing] = await db
          .select({ employeeId: applicantNotes.employeeId })
          .from(applicantNotes)
          .where(
            and(
              eq(applicantNotes.id, id),
              operationalApplicationPredicate(applicantNotes.rarApplicantId)
            )
          )
          .for("update");
        if (!existing) return { outcome: "not_found" };
        if (existing.employeeId !== currentOperationalScope()?.actorEmployeeId)
          return { outcome: "forbidden" };

        await db
          .delete(applicantNotes)
          .where(
            and(
              eq(applicantNotes.id, id),
              operationalApplicationPredicate(applicantNotes.rarApplicantId)
            )
          );
        return { outcome: "ok" };
      });
    },

    async clearForApplicant(applicantId) {
      await db
        .delete(applicantNotes)
        .where(
          and(
            eq(applicantNotes.rarApplicantId, applicantId),
            operationalApplicationPredicate(applicantNotes.rarApplicantId)
          )
        );
    },
  };
}
