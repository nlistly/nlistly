import { desc, eq } from "drizzle-orm";
import {
  feedbackInputError,
  roleOrder,
  type FeedbackInput,
  type ThemeMode,
  type UserFeedback,
} from "@nlistly/shared";
import { db as productionDb } from "../index.js";
import { auditEvents, employees, userFeedback } from "../schema.js";
export type FeedbackStore = {
  submit: (
    input: FeedbackInput,
    username: string
  ) => Promise<{ status: "submitted"; id: number } | { status: "forbidden" | "conflict" }>;
  list: () => Promise<UserFeedback[]>;
  remove: (id: number, username: string) => Promise<"deleted" | "not-found" | "forbidden">;
};
function report(row: typeof userFeedback.$inferSelect): UserFeedback {
  return {
    ...row,
    themeMode: row.themeMode as ThemeMode,
    capturedAt: row.capturedAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  };
}
export function createFeedbackStore(database = productionDb): FeedbackStore {
  return {
    async submit(input, username) {
      if (feedbackInputError(input)) throw new Error("Invalid feedback.");
      return database.transaction(
        async (tx) => {
          const [actor] = await tx
            .select()
            .from(employees)
            .where(eq(employees.namecode, username))
            .for("update");
          if (!actor || actor.disabled || !roleOrder.some((role) => role === actor.securityRole))
            return { status: "forbidden" as const };
          const notes = input.notes.trim();
          const [inserted] = await tx
            .insert(userFeedback)
            .values({
              ...input,
              notes,
              capturedAt: new Date(input.capturedAt),
              employeeId: actor.id,
              submitterName: `${actor.firstName} ${actor.lastName}`.trim(),
            })
            .onConflictDoNothing({ target: userFeedback.submissionId })
            .returning();
          if (!inserted) {
            const [existing] = await tx
              .select()
              .from(userFeedback)
              .where(eq(userFeedback.submissionId, input.submissionId));
            if (
              !existing ||
              existing.employeeId !== actor.id ||
              existing.notes !== notes ||
              existing.pagePath !== input.pagePath ||
              existing.themeName !== input.themeName ||
              existing.themeMode !== input.themeMode ||
              existing.capturedAt.toISOString() !== input.capturedAt
            )
              return { status: "conflict" as const };
            return { status: "submitted" as const, id: existing.id };
          }
          await tx.insert(auditEvents).values({
            entityType: "user_feedback",
            entityId: inserted.id,
            action: "submitted",
            changedBy: username,
            changedByEmployeeId: actor.id,
            details: { pagePath: inserted.pagePath, themeName: inserted.themeName },
          });
          return { status: "submitted" as const, id: inserted.id };
        },
        { isolationLevel: "read committed" }
      );
    },
    async list() {
      return (
        await database
          .select()
          .from(userFeedback)
          .orderBy(desc(userFeedback.createdAt), desc(userFeedback.id))
      ).map(report);
    },
    async remove(id, username) {
      return database.transaction(
        async (tx) => {
          const [actor] = await tx
            .select()
            .from(employees)
            .where(eq(employees.namecode, username))
            .for("update");
          if (!actor || actor.disabled || actor.securityRole !== "admin")
            return "forbidden" as const;
          const deleted = await tx
            .delete(userFeedback)
            .where(eq(userFeedback.id, id))
            .returning({ id: userFeedback.id });
          if (!deleted.length) return "not-found" as const;
          await tx.insert(auditEvents).values({
            entityType: "user_feedback",
            entityId: id,
            action: "deleted",
            changedBy: username,
            changedByEmployeeId: actor.id,
            details: { id },
          });
          return "deleted" as const;
        },
        { isolationLevel: "read committed" }
      );
    },
  };
}
