import { expect, it, vi } from "vitest";
import { setTimeout as delay } from "node:timers/promises";
import { createRecruitmentPostgresFixture } from "../../../__tests__/fixtures/recruitmentPostgres.js";
import { createEmployeeImportStore } from "../employeeImport.js";
vi.mock("dotenv", () => ({ default: { config: () => ({}) } }));
const url = process.env.POSTGRES_TEST_DATABASE_URL;
const input = {
  csv: "Namecode,First name,Last name,Department\nada,Ada,Lovelace,SDG",
  mapping: { namecode: 0, firstName: 1, lastName: 2, department: 3 },
};
it.skipIf(!url)(
  "serializes competing imports and rechecks administrator authority after an observed lock wait",
  async () => {
    const f = await createRecruitmentPostgresFixture(url!);
    try {
      await f.pool.query(
        "INSERT INTO employees(id,\"firstName\",\"lastName\",namecode,\"securityRole\") VALUES (1,'Admin','Fixture','admin','admin')"
      );
      const store = createEmployeeImportStore(f.database);
      const blocker = await f.pool.connect();
      let pending: Promise<unknown> | undefined;
      try {
        await blocker.query("BEGIN");
        const pid = (await blocker.query("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
        await blocker.query("SELECT id FROM organisation_control WHERE id=1 FOR UPDATE");
        pending = store.import(input, "admin").then(
          (result) => result,
          (error: unknown) => error
        );
        const deadline = Date.now() + 5000;
        let waiting = false;
        while (Date.now() < deadline) {
          const observed = await f.pool.query(
            "SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND $1 = ANY(pg_blocking_pids(pid))",
            [pid]
          );
          if (observed.rowCount) {
            waiting = true;
            break;
          }
          await delay(20);
        }
        expect(
          waiting,
          "import transaction must be observed waiting for the organisation lock"
        ).toBe(true);
        await blocker.query("UPDATE employees SET \"securityRole\"='manager' WHERE id=1");
        await blocker.query("COMMIT");
        expect(await pending).toMatchObject({ status: 403 });
      } finally {
        await blocker.query("ROLLBACK");
        blocker.release();
        await pending;
      }
      expect((await f.pool.query("SELECT id FROM employees")).rowCount).toBe(1);
      expect((await f.pool.query("SELECT id FROM audit_events")).rowCount).toBe(0);
      await f.pool.query("UPDATE employees SET \"securityRole\"='admin' WHERE id=1");
      const results = await Promise.all([
        store.import(input, "admin"),
        store.import(input, "admin"),
      ]);
      expect(results.map((result) => result.status).sort()).toEqual(["imported", "invalid"]);
      expect((await f.pool.query("SELECT id FROM employees WHERE namecode='ada'")).rowCount).toBe(
        1
      );
      expect(
        (await f.pool.query("SELECT id FROM audit_events WHERE \"entityType\"='employee'")).rowCount
      ).toBe(1);
    } finally {
      await f.cleanup();
    }
  },
  60000
);
