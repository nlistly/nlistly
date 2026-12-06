import { createECDH, randomBytes, randomUUID } from "node:crypto";
import type { QueryResult } from "pg";
import { expect, it, vi } from "vitest";
import { createRecruitmentPostgresFixture } from "../../__tests__/fixtures/recruitmentPostgres.js";
import { createInductionStore } from "../../db/induction/store.js";
import { createPushStore } from "../../push/store.js";
import { createPushTaskDomain } from "../domain.js";
import { createPostgresEmailDatabase } from "../store.js";

vi.mock("../../db/index.js", () => ({
  get db() {
    throw new Error("Inject the owned database");
  },
}));

const url = process.env.POSTGRES_TEST_DATABASE_URL;

function latch<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

it.skipIf(!url)(
  "commits manual induction when session revocation overlaps creation capture",
  async () => {
    const f = await createRecruitmentPostgresFixture(url!);
    const selected = latch<{ pid: number; count: number }>();
    const resume = latch<void>();
    let creation: Promise<number> | undefined;
    let deletion: Promise<void> | undefined;
    try {
      await f.pool.query(`
      INSERT INTO employees (id,namecode,"firstName","lastName","securityRole","orgUnitId") VALUES
        (10,'operator','Fictional','Operator','admin',1),
        (11,NULL,'Fictional','Starter',NULL,1);
      INSERT INTO induction_cohorts (id,name,"plannedInductionStartDate","createdByEmployeeId","updatedByEmployeeId")
        VALUES (1,'Fictional cohort','2030-01-01',10,10);
    `);
      const core = createInductionStore(f.database);
      const category = await core.saveCategory("operator", {
        name: "Fixture",
        sortOrder: 0,
        enabled: true,
      });
      await core.saveTemplate("operator", {
        title: "Fixture task",
        description: null,
        phase: "post-induction",
        categoryId: category.id,
        enabled: true,
        targets: { roleIds: [], disciplineIds: [], teamIds: [] },
      });
      const push = createPushStore(
        createPostgresEmailDatabase(f.pool),
        createPushTaskDomain(f.database).readInductionWork
      );
      const now = new Date();
      const hash = "a".repeat(64);
      const pair = createECDH("prime256v1");
      pair.generateKeys();
      await push.subscribe(
        "operator",
        { hash, expiresAt: new Date(+now + 3600_000) },
        {
          endpoint: "https://fcm.googleapis.com/fcm/send/induction-deletion-fixture",
          keys: {
            p256dh: pair.getPublicKey().toString("base64url"),
            auth: randomBytes(16).toString("base64url"),
          },
        },
        ["induction_work"],
        now
      );

      const observedPool = new Proxy(f.pool, {
        get(pool, key) {
          if (key === "connect")
            return async () => {
              const client = await pool.connect();
              return new Proxy(client, {
                get(connection, method) {
                  if (method === "query")
                    return async (...args: unknown[]) => {
                      const result = (await Reflect.apply(
                        connection.query,
                        connection,
                        args
                      )) as QueryResult;
                      const first = args[0];
                      if (
                        first &&
                        typeof first === "object" &&
                        "text" in first &&
                        /from "push_subscriptions"\s+inner join "induction_push_activations"/i.test(
                          String(first.text)
                        )
                      ) {
                        const { rows } = await connection.query<{ pid: number }>(
                          "SELECT pg_backend_pid() AS pid"
                        );
                        selected.resolve({ pid: rows[0]!.pid, count: result.rows.length });
                        await resume.promise;
                      }
                      return result;
                    };
                  const value: unknown = Reflect.get(connection, method, connection);
                  return typeof value === "function" ? value.bind(connection) : value;
                },
              });
            };
          const value: unknown = Reflect.get(pool, key, pool);
          return typeof value === "function" ? value.bind(pool) : value;
        },
      });
      creation = createInductionStore(f.snapshotDatabase(observedPool))
        .manual("operator", { employeeId: 11, cohortId: 1 })
        .then((run) => run.id);
      const { pid, count } = await Promise.race([
        selected.promise,
        creation.then(() => {
          throw new Error("Creation did not select push candidates");
        }),
      ]);
      expect(count).toBe(1);

      let revoked = false;
      let revokeError: unknown;
      deletion = push.revokeSession(hash).then(
        () => {
          revoked = true;
        },
        (error: unknown) => {
          revokeError = error;
        }
      );
      let blocked = false;
      const deadline = performance.now() + 900;
      while (!revoked && !blocked && !revokeError && performance.now() < deadline) {
        const { rows } = await f.pool.query<{ pid: number }>(
          `SELECT pid FROM pg_stat_activity
         WHERE datname=current_database() AND wait_event_type='Lock'
           AND query LIKE 'SELECT id FROM push_subscriptions WHERE session_hash=%'
           AND $1::int = ANY(pg_blocking_pids(pid))`,
          [pid]
        );
        blocked = rows.some((row) => row.pid !== pid);
      }
      if (revokeError) throw revokeError;
      expect(revoked || blocked, "deletion must commit or be blocked by the creation backend").toBe(
        true
      );
      resume.resolve();
      // Show the actual database cause on RED, not only Drizzle's SQL wrapper.
      const id = await creation.catch((error: unknown) => {
        if (error instanceof Error && error.cause instanceof Error) throw error.cause;
        throw error;
      });
      await deletion;
      if (revokeError) throw revokeError;
      expect(blocked, "creation must hold the subscription until commit").toBe(true);
      expect((await f.pool.query("SELECT id FROM induction_members")).rows).toEqual([{ id }]);
      expect((await f.pool.query("SELECT id FROM induction_tasks")).rowCount).toBe(1);
      for (const table of [
        "push_subscriptions",
        "induction_push_activations",
        "induction_push_receipts",
        "push_deliveries",
      ])
        expect((await f.pool.query(`SELECT * FROM ${table}`)).rows).toEqual([]);
    } finally {
      resume.resolve();
      await Promise.allSettled([creation, deletion]);
      await f.cleanup();
    }
  },
  60_000
);
