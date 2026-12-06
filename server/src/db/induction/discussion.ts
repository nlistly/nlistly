import { and, eq, isNull } from "drizzle-orm";
import { inductionNotes as notes, inductionEmailPreferences as preferences } from "../schema.js";
import { audit, fail, type Reader, type Tx } from "./common.js";
import { detail, scopedRun } from "./read.js";
import type { InductionOperator } from "./scope.js";

type NoteChange =
  | { kind: "add"; body: string }
  | { kind: "edit"; noteId: number; body: string; expectedEditedAt: string | null }
  | { kind: "delete"; noteId: number; expectedEditedAt: string | null };
export async function changeNote(
  tx: Tx,
  op: InductionOperator,
  username: string,
  id: number,
  change: NoteChange
) {
  await scopedRun(tx, op, id);
  if (change.kind === "add") {
    const [note] = await tx
      .insert(notes)
      .values({ inductionId: id, employeeId: op.employeeId, body: change.body })
      .returning({ id: notes.id });
    await audit(tx, username, op.employeeId, id, "note_added", { noteId: note.id });
  } else {
    const where = and(
      eq(notes.id, change.noteId),
      eq(notes.inductionId, id),
      isNull(notes.deletedAt)
    );
    const [note] = await tx.select().from(notes).where(where);
    if (!note) fail(404, "induction_note_not_found");
    if (note.employeeId !== op.employeeId) fail(403, "induction_note_author_required");
    if ((note.editedAt?.toISOString() ?? null) !== change.expectedEditedAt)
      fail(409, "stale_revision");
    const changedAt = new Date(
      Math.max(Date.now(), (note.editedAt ?? note.createdAt).getTime() + 1)
    );
    if (change.kind === "edit") {
      await tx.update(notes).set({ body: change.body, editedAt: changedAt }).where(where);
      await audit(tx, username, op.employeeId, id, "note_edited", {
        noteId: note.id,
        previousBody: note.body,
        body: change.body,
      });
    } else {
      await tx.update(notes).set({ body: null, deletedAt: changedAt }).where(where);
      await audit(tx, username, op.employeeId, id, "note_deleted", {
        noteId: note.id,
        previousBody: note.body,
      });
    }
  }
  return detail(tx, op, id);
}
export async function emailPreference(conn: Reader, op: InductionOperator) {
  const [row] = await conn
    .select({ enabled: preferences.enabled })
    .from(preferences)
    .where(eq(preferences.employeeId, op.employeeId));
  return row ?? { enabled: true };
}
export async function saveEmailPreference(
  tx: Tx,
  op: InductionOperator,
  username: string,
  enabled: boolean
) {
  const before = await emailPreference(tx, op);
  if (before.enabled === enabled) return before;
  const [saved] = await tx
    .insert(preferences)
    .values({ employeeId: op.employeeId, enabled })
    .onConflictDoUpdate({ target: preferences.employeeId, set: { enabled, updatedAt: new Date() } })
    .returning({ enabled: preferences.enabled });
  await audit(
    tx,
    username,
    op.employeeId,
    op.employeeId,
    "updated",
    { before, after: saved },
    "induction_email_preference"
  );
  return saved;
}
