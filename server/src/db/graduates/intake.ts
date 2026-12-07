import { eq } from "drizzle-orm";
import { graduateRars, graduates } from "../schema.js";
import type { Tx } from "../induction/common.js";
import { graduateAudit } from "./common.js";

/** Called after locking the RAR and application, on the offer outcome transaction. */
export async function createGraduateFromAcceptedOffer(
  tx: Tx,
  rar: { id: number; orgUnitId: number },
  applicationId: number,
  actorId: number,
  username: string
) {
  const [marker] = await tx.select().from(graduateRars).where(eq(graduateRars.rarId, rar.id));
  if (!marker) return;
  const [created] = await tx
    .insert(graduates)
    .values({
      sourceApplicationId: applicationId,
      createdByEmployeeId: actorId,
      programmeOrgUnitId: rar.orgUnitId,
    })
    .onConflictDoNothing({ target: graduates.sourceApplicationId })
    .returning({ id: graduates.id });
  if (created)
    await graduateAudit(tx, username, actorId, created.id, "enrolled", {
      source: "application",
      applicationId,
      programmeOrgUnitId: rar.orgUnitId,
    });
}
