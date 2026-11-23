import type { Pool } from "pg";
import type { SnapshotDatabase } from "../../db/readSnapshot.js";
import { orgUnits, organisationControl, interviewTypes, workflowStates } from "../../db/schema.js";

export async function seedEmailPostgresFixture(database: SnapshotDatabase): Promise<void> {
  await database.insert(orgUnits).values({ id: 1, name: "Synthetic root" }).onConflictDoNothing();
  await database
    .insert(organisationControl)
    .values({ id: 1, timeZone: "Australia/Adelaide", revision: 1 })
    .onConflictDoNothing();
  await database
    .insert(interviewTypes)
    .values([
      { id: 1, name: "technical" },
      { id: 2, name: "soft-skills" },
    ])
    .onConflictDoNothing();
  await database
    .insert(workflowStates)
    .values({ id: 1, name: "New", sortOrder: 0, section: "entry" })
    .onConflictDoNothing();
}

export async function installEmailFailureTrigger(
  pool: Pool,
  name: string,
  table: string,
  event: "INSERT" | "UPDATE",
  message: string,
  condition?: string
): Promise<void> {
  if (
    ![name, table].every((value) => /^[a-z_]+$/.test(value)) ||
    !/^Synthetic [a-z ]+$/.test(message) ||
    (condition !== undefined && condition !== "NEW.state = 'leased'")
  )
    throw new Error("Invalid owned trigger fixture");
  await pool.query(`CREATE FUNCTION ${name}_fn() RETURNS trigger LANGUAGE plpgsql AS $body$ BEGIN
    ${condition ? `IF ${condition} THEN` : ""} RAISE EXCEPTION '${message}' USING ERRCODE = 'P0001'; ${condition ? "END IF;" : ""}
    RETURN NEW; END $body$`);
  await pool.query(
    `CREATE TRIGGER ${name} BEFORE ${event} ON ${table} FOR EACH ROW EXECUTE FUNCTION ${name}_fn()`
  );
}
export async function removeEmailFailureTrigger(
  pool: Pool,
  name: string,
  table: string
): Promise<void> {
  if (![name, table].every((value) => /^[a-z_]+$/.test(value)))
    throw new Error("Invalid owned trigger fixture");
  await pool.query(`DROP TRIGGER IF EXISTS ${name} ON ${table}`);
  await pool.query(`DROP FUNCTION IF EXISTS ${name}_fn()`);
}
