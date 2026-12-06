import { and, asc, eq, gt, sql } from "drizzle-orm";
import type { OrganisationDatabase } from "../organisation/organisation.js";
import { pushDeliveries, pushSubscriptions } from "../pushSchema.js";
import { inductionPushActivations, inductionPushReceipts } from "../inductionPushSchema.js";
import { listInductionWork } from "./notificationTasks.js";

type Transaction = Parameters<Parameters<OrganisationDatabase["transaction"]>[0]>[0];

/** Capture consent and scope at creation, in the transaction that assigned the initial tasks. */
export async function recordInductionCreation(tx: Transaction, inductionId: number): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(736912473, 1)`);
  const candidates = await tx
    .select({
      subscriptionId: pushSubscriptions.id,
      employeeId: pushSubscriptions.employeeId,
      revision: pushSubscriptions.revision,
      activationId: inductionPushActivations.activationId,
    })
    .from(pushSubscriptions)
    .innerJoin(
      inductionPushActivations,
      and(
        eq(inductionPushActivations.subscriptionId, pushSubscriptions.id),
        eq(inductionPushActivations.revision, pushSubscriptions.revision)
      )
    )
    .where(
      and(
        gt(pushSubscriptions.expiresAt, sql`clock_timestamp()`),
        sql`${pushSubscriptions.events} @> '["induction_work"]'::jsonb`
      )
    )
    // Activation takes the advisory lock before writing the subscription. Deletion
    // does not take it, so lock the eligible FK parents through the receipt write.
    // Match the ID order used by session revocation and expiry cleanup.
    .orderBy(asc(pushSubscriptions.id))
    .for("no key update", { of: pushSubscriptions });
  const workByEmployee = new Map<
    number,
    Awaited<ReturnType<typeof listInductionWork>>[number] | undefined
  >();
  for (const candidate of candidates) {
    if (!workByEmployee.has(candidate.employeeId)) {
      workByEmployee.set(
        candidate.employeeId,
        (await listInductionWork(tx, candidate.employeeId, inductionId))[0]
      );
    }
    const work = workByEmployee.get(candidate.employeeId);
    if (!work) continue;
    const inserted = await tx
      .insert(inductionPushReceipts)
      .values({
        subscriptionId: candidate.subscriptionId,
        activationId: candidate.activationId,
        inductionId,
      })
      .onConflictDoNothing()
      .returning({ inductionId: inductionPushReceipts.inductionId });
    if (inserted.length)
      await tx.insert(pushDeliveries).values({
        subscriptionId: candidate.subscriptionId,
        revision: candidate.revision,
        eventType: "induction_work",
        taskKey: `${inductionId}:${work.workRevision}:${candidate.activationId}`,
      });
  }
}
