import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createDrizzleEmailSession as drizzleSession } from "../domain.js";
import {
  seedEmailPostgresFixture,
  installEmailFailureTrigger,
  removeEmailFailureTrigger,
} from "../../__tests__/fixtures/postgresql.fixture.js";
import { Client, Pool } from "pg";
import { createRecruitmentPostgresFixture } from "../../__tests__/fixtures/recruitmentPostgres.js";
import { employees } from "../../db/schema.js";
import {
  createEmailStore,
  createPostgresEmailDatabase,
  enqueueEmail,
  type EmailDatabase,
  type EnqueueEmail,
} from "../store.js";
import {
  createEmailAdminStore,
  EmailSettingConflict,
  type EmailAdminStore,
} from "../settingsStore.js";
import { defaultEvent, defaultTemplate, EVENT_TYPES } from "../settings.js";

const url = process.env.POSTGRES_TEST_DATABASE_URL;
const now = new Date("2026-11-01T12:34:56.789Z");

describe.skipIf(!url)("email SQL stores on owned PostgreSQL 18 through the fresh journal", () => {
  let f: Awaited<ReturnType<typeof createRecruitmentPostgresFixture>>;
  let db: EmailDatabase;
  let recipientId: number;
  let otherRecipientId: number;
  let adminId: number;
  const actorIds = new Map<string, number>();
  beforeAll(async () => {
    f = await createRecruitmentPostgresFixture(url!);
    await seedEmailPostgresFixture(f.database);
    db = createPostgresEmailDatabase(f.pool);
    recipientId = Number(
      (
        await f.database
          .insert(employees)
          .values({
            namecode: "email-synthetic-one",
            firstName: "Synthetic",
            lastName: "One",
            securityRole: "user",
          })
          .returning({ id: employees.id })
      )[0]!.id
    );
    otherRecipientId = Number(
      (
        await f.database
          .insert(employees)
          .values({
            namecode: "email-synthetic-two",
            firstName: "Synthetic",
            lastName: "Two",
            securityRole: "user",
          })
          .returning({ id: employees.id })
      )[0]!.id
    );
    for (const namecode of [
      "synthetic.admin",
      "stale.admin",
      "second.admin",
      "first.admin",
      "disabled.admin",
      "revoked.admin",
    ]) {
      const id = Number(
        (
          await f.database
            .insert(employees)
            .values({
              namecode,
              firstName: "Synthetic",
              lastName: "Admin",
              securityRole: namecode === "revoked.admin" ? "user" : "admin",
              disabled: namecode === "disabled.admin",
            })
            .returning({ id: employees.id })
        )[0]!.id
      );
      actorIds.set(namecode, id);
      if (namecode === "synthetic.admin") adminId = id;
    }
    const { rows: version } = await f.pool.query(
      "SELECT VERSION() AS version, current_database() AS owned_schema"
    );
    console.info("Owned email PostgreSQL fixture", version[0]);
  }, 120000);
  afterAll(async () => {
    if (!f) return;
    await f.cleanup();
    const verifier = new Client({ connectionString: url! });
    await verifier.connect();
    try {
      const { rows: rows } = await verifier.query(
        "SELECT (SELECT COUNT(*)::int FROM pg_database WHERE datname=$1) AS schemas_remaining, (SELECT COUNT(*)::int FROM pg_stat_activity WHERE datname=$1) AS connections_remaining",
        [f.schemaName]
      );
      expect(rows[0]).toMatchObject({ schemas_remaining: 0, connections_remaining: 0 });
      console.info("Owned email PostgreSQL cleanup verified", rows[0]);
    } finally {
      await verifier.end();
    }
  }, 30000);
  beforeEach(async () => {
    await f.pool.query("DELETE FROM email_outbox");
    await f.pool.query("DELETE FROM email_setting_audit");
    await f.pool.query("DELETE FROM email_settings");
    await f.database
      .update(employees)
      .set({ firstName: "Synthetic" })
      .where(eq(employees.id, recipientId));
    await f.database
      .update(employees)
      .set({ securityRole: "admin", disabled: false })
      .where(eq(employees.id, adminId));
  });
  function event(key = "interview:synthetic:1", id = recipientId): EnqueueEmail {
    return {
      eventType: "panel_assigned",
      recipientId: id,
      eventKey: key,
      windowKey: "immediate",
      tasks: [{ key: "interview:synthetic", type: "panel_assigned", recipientId: id }],
      now,
    };
  }
  async function outbox() {
    return (await f.pool.query("SELECT * FROM email_outbox ORDER BY id")).rows.map((row) => ({
      ...row,
      id: Number(row.id),
      recipient_id: Number(row.recipient_id),
      attempts: Number(row.attempts),
    }));
  }
  async function employee() {
    return (await f.database.select().from(employees).where(eq(employees.id, recipientId)))[0]!;
  }
  async function settingsSnapshot() {
    return {
      settings: (await f.pool.query("SELECT * FROM email_settings ORDER BY setting_key")).rows.map(
        (row) => ({
          ...row,
          version: Number(row.version),
          updated_by_employee_id: Number(row.updated_by_employee_id),
        })
      ),
      audits: (await f.pool.query("SELECT * FROM email_setting_audit ORDER BY id")).rows.map(
        (row) => ({
          ...row,
          id: Number(row.id),
          version: Number(row.version),
          actor_employee_id: Number(row.actor_employee_id),
        })
      ),
    };
  }
  function gateCommit(base: EmailDatabase) {
    let reached!: () => void, release!: () => void;
    const holding = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const database: EmailDatabase = {
      query: base.query,
      transaction: (work) =>
        base.transaction(async (tx) => {
          const result = await work(tx);
          reached();
          await gate;
          return result;
        }),
    };
    return { database, holding, release };
  }
  function independentPool() {
    return new Pool({ connectionString: f.connectionString, max: 2, options: "-c timezone=UTC" });
  }
  function drizzleDatabase(): EmailDatabase {
    return {
      query: drizzleSession(f.database).query,
      transaction: (work) => f.database.transaction((tx) => work(drizzleSession(tx))),
    };
  }

  it("has actual PostgreSQL/FK/dedupe/audit constraints and millisecond UTC columns", async () => {
    const { rows: tables } = await f.pool.query(
      "SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_name IN ('email_outbox','email_settings','email_setting_audit') ORDER BY table_name"
    );
    expect(tables).toHaveLength(3);
    const { rows: columns } = await f.pool.query(
      "SELECT column_name, datetime_precision FROM information_schema.columns WHERE table_schema='public' AND table_name='email_outbox' AND data_type='timestamp with time zone'"
    );
    expect(columns.map((row) => row.column_name).sort()).toEqual([
      "available_at",
      "created_at",
      "lease_until",
      "updated_at",
    ]);
    expect(columns.every((row) => row.datetime_precision === 3)).toBe(true);
    const { rows: fks } = await f.pool.query(
      "SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid='email_outbox'::regclass AND contype='f'"
    );
    expect(fks).toEqual([
      expect.objectContaining({
        definition: expect.stringMatching(
          /FOREIGN KEY \(recipient_id\) REFERENCES employees\(id\)/
        ),
      }),
    ]);
    await expect(
      enqueueEmail(f.pool, event("missing-recipient", 2147483647))
    ).rejects.toMatchObject({ code: "23503" });
    expect(await enqueueEmail(f.pool, event())).toBe(true);
    await expect(
      f.pool.query("DELETE FROM employees WHERE id=$1", [recipientId])
    ).rejects.toMatchObject({ code: "23001" });
    await expect(
      f.pool.query(
        "INSERT INTO email_outbox (event_type,recipient_id,event_key,window_key,tasks,available_at,message_id,created_at,updated_at) SELECT event_type,recipient_id,event_key,window_key,tasks,available_at,message_id,created_at,updated_at FROM email_outbox"
      )
    ).rejects.toMatchObject({ code: "23505" });
    await f.pool.query(
      "INSERT INTO email_setting_audit (setting_key,version,actor_employee_id,before_value,after_value,created_at) VALUES ('screen_cvs',2,$1,'{}','{}',$2)",
      [adminId, now]
    );
    await expect(
      f.pool.query(
        "INSERT INTO email_setting_audit (setting_key,version,actor_employee_id,before_value,after_value,created_at) VALUES ('screen_cvs',2,$1,'{}','{}',$2)",
        [adminId, now]
      )
    ).rejects.toMatchObject({ code: "23505" });
  });

  it("keeps numeric settings/audit references across account rename and rejects invalid employee FKs", async () => {
    const store = createEmailAdminStore(db);
    const saved = await store.saveTemplate(defaultTemplate(), "synthetic.admin");
    const before = await settingsSnapshot();
    try {
      await f.database
        .update(employees)
        .set({ namecode: "renamed.admin" })
        .where(eq(employees.id, adminId));
      expect(await settingsSnapshot()).toEqual(before);
      await store.saveTemplate(saved, "renamed.admin");
      const after = await settingsSnapshot();
      expect(after.settings[0]!.updated_by_employee_id).toBe(adminId);
      expect(after.audits.map((row) => row.actor_employee_id)).toEqual([adminId, adminId]);
      expect(after.settings[0]).not.toHaveProperty("updated_by");
      expect(after.audits[0]).not.toHaveProperty("actor");
      await expect(
        f.pool.query("UPDATE email_settings SET updated_by_employee_id=2147483647")
      ).rejects.toMatchObject({ code: "23503" });
      await expect(
        f.pool.query(
          "INSERT INTO email_setting_audit (setting_key,version,actor_employee_id,before_value,after_value,created_at) VALUES ('template',4,2147483647,'{}','{}',$1)",
          [now]
        )
      ).rejects.toMatchObject({ code: "23503" });
      expect(await settingsSnapshot()).toEqual(after);
    } finally {
      await f.database
        .update(employees)
        .set({ namecode: "synthetic.admin" })
        .where(eq(employees.id, adminId));
    }
  });

  it("uses conflict-returning dedupe without aborting transactions and keeps all four dedupe dimensions", async () => {
    expect(await enqueueEmail(f.pool, event())).toBe(true);
    expect(await enqueueEmail(f.pool, event())).toBe(false);
    expect(await enqueueEmail(f.pool, event("other-event"))).toBe(true);
    expect(await enqueueEmail(f.pool, { ...event(), windowKey: "other-window" })).toBe(true);
    expect(await enqueueEmail(f.pool, event(undefined, otherRecipientId))).toBe(true);
    expect(await enqueueEmail(f.pool, { ...event(), eventType: "digest" })).toBe(true);
    const rows = await outbox();
    expect(rows).toHaveLength(5);
    expect(new Set(rows.map((row) => row.message_id)).size).toBe(5);
    expect(rows[0]!.tasks).toEqual(event().tasks);
  });

  it("rolls back business and enqueue together on the same raw transaction connection", async () => {
    const before = await employee();
    await expect(
      db.transaction(async (tx) => {
        await tx.query("UPDATE employees SET \"firstName\"='Uncommitted' WHERE id=$1", [
          recipientId,
        ]);
        expect(await enqueueEmail(tx, event())).toBe(true);
        throw new Error("synthetic business rejection");
      })
    ).rejects.toThrow("synthetic business rejection");
    expect(await employee()).toEqual(before);
    expect(await outbox()).toEqual([]);
    await db.transaction(async (tx) => {
      await tx.query("UPDATE employees SET \"firstName\"='Committed' WHERE id=$1", [recipientId]);
      expect(await enqueueEmail(tx, event())).toBe(true);
    });
    expect((await employee()).firstName).toBe("Committed");
    expect(await outbox()).toHaveLength(1);
  });

  it("keeps a real ORM transaction usable after conflict-returning dedupe but rolls back actual wrapped FK/storage errors", async () => {
    expect(await enqueueEmail(f.pool, event())).toBe(true);
    const result = await f.database.transaction(async (tx) => {
      await tx
        .update(employees)
        .set({ firstName: "Duplicate committed" })
        .where(eq(employees.id, recipientId));
      return enqueueEmail(drizzleSession(tx), event());
    });
    expect(result).toBe(false);
    expect((await employee()).firstName).toBe("Duplicate committed");
    const before = await employee(),
      beforeOutbox = await outbox();
    await expect(
      f.database.transaction(async (tx) => {
        await tx
          .update(employees)
          .set({ firstName: "FK rollback" })
          .where(eq(employees.id, recipientId));
        await enqueueEmail(drizzleSession(tx), event("missing-recipient", 2147483647));
      })
    ).rejects.toMatchObject({ cause: { code: "23503" } });
    expect(await employee()).toEqual(before);
    expect(await outbox()).toEqual(beforeOutbox);
    await installEmailFailureTrigger(
      f.pool,
      "email_enqueue_fail",
      "email_outbox",
      "INSERT",
      "Synthetic email storage failure"
    );
    try {
      await expect(
        f.database.transaction(async (tx) => {
          await tx
            .update(employees)
            .set({ firstName: "Storage rollback" })
            .where(eq(employees.id, recipientId));
          await enqueueEmail(drizzleSession(tx), event("storage-reject"));
        })
      ).rejects.toMatchObject({
        cause: { code: "P0001", message: "Synthetic email storage failure" },
      });
      expect(await employee()).toEqual(before);
      expect(await outbox()).toEqual(beforeOutbox);
    } finally {
      await removeEmailFailureTrigger(f.pool, "email_enqueue_fail", "email_outbox");
    }
  });

  it.each(["pg", "drizzle"] as const)(
    "binds real %s LIMIT integers and round-trips UTC milliseconds even in a non-UTC Node timezone",
    async (driver) => {
      const store = createEmailStore(driver === "pg" ? db : drizzleDatabase());
      await store.enqueue(event());
      await store.enqueue(event("second"));
      const rows = await outbox();
      expect(rows[0]!.created_at).toBeInstanceOf(Date);
      expect(rows[0]!.created_at.toISOString()).toBe(now.toISOString());
      const { rows: formatted } = await f.pool.query(
        "SELECT to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS.US') AS utc FROM email_outbox ORDER BY id LIMIT 1"
      );
      expect(formatted[0]!.utc).toBe("2026-11-01 12:34:56.789000");
      expect(await store.deliveries(1)).toEqual([
        expect.objectContaining({
          id: rows[1]!.id,
          createdAt: now.toISOString(),
          updatedAt: now.toISOString(),
        }),
      ]);
      expect(await store.claim(now, 1)).toEqual([
        expect.objectContaining({
          id: rows[0]!.id,
          attempts: 1,
          state: "leased",
          tasks: event().tasks,
        }),
      ]);
    }
  );

  it.each([false, true])(
    "lets two independent workers claim distinct rows while the first holds real locks (recovering=%s)",
    async (recovering) => {
      await enqueueEmail(f.pool, event("first"));
      await enqueueEmail(f.pool, event("second"));
      if (recovering) {
        await enqueueEmail(f.pool, event("expired-send"));
        await f.pool.query(
          "UPDATE email_outbox SET state='sending',lease_until=$1,lease_token='expired-token' WHERE event_key='expired-send'",
          [now]
        );
      }
      const rows = await outbox(),
        gate = gateCommit(db),
        pool2 = independentPool();
      const base2 = createPostgresEmailDatabase(pool2);
      const db2: EmailDatabase = {
        query: base2.query,
        transaction: (work) =>
          base2.transaction(async (tx) => {
            await tx.query("SET LOCAL lock_timeout='2s'");
            return work(tx);
          }),
      };
      const first = createEmailStore(gate.database).claim(now, 1);
      try {
        await Promise.race([
          gate.holding,
          first.then(() => {
            throw new Error("Claim did not reach the commit gate");
          }),
        ]);
        const { rows: locks } = await f.pool.query(
          "SELECT mode FROM pg_locks WHERE relation='email_outbox'::regclass AND granted"
        );
        expect(locks.length).toBeGreaterThan(0);
        let settled = false;
        const second = createEmailStore(db2)
          .claim(now, 1)
          .then(
            (value) => ({ value, error: null }),
            (error: unknown) => ({ value: null, error })
          )
          .finally(() => {
            settled = true;
          });
        let observedWait = false;
        for (let attempt = 0; attempt < 100 && !settled; attempt++) {
          const { rows: waits } = await f.pool.query(
            "SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND cardinality(pg_blocking_pids(pid)) > 0"
          );
          if (waits.length) {
            observedWait = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        const outcome = await second;
        expect({ observedWait, error: outcome.error }).toEqual({
          observedWait: false,
          error: null,
        });
        expect(outcome.value).toEqual([
          expect.objectContaining({ id: rows[1]!.id, state: "leased", attempts: 1 }),
        ]);
      } finally {
        gate.release();
        try {
          await first;
        } finally {
          await pool2.end();
        }
      }
      const persisted = await outbox();
      expect(persisted.slice(0, 2).map((row) => row.state)).toEqual(["leased", "leased"]);
      expect(new Set(persisted.slice(0, 2).map((row) => row.lease_token)).size).toBe(2);
      if (recovering)
        expect(persisted[2]).toMatchObject({
          state: "ambiguous",
          reason: "lease_expired_during_send",
          lease_token: null,
        });
    },
    15000
  );

  it("recovers leased restart to retry but sending restart to ambiguous, never replaying a possible send", async () => {
    const store = createEmailStore(db);
    await store.enqueue(event("leased-restart"));
    await store.enqueue(event("sending-restart"));
    const [leased, sending] = await store.claim(now, 2);
    expect(await store.markSending(sending!.id, sending!.leaseToken, now)).toBe(true);
    const restartedAt = new Date(+now + 300001),
      retryAt = new Date(+restartedAt + 30000);
    await f.pool.query("UPDATE email_outbox SET available_at=$1 WHERE id=$2", [
      retryAt,
      leased!.id,
    ]);
    const restarted = createEmailStore(createPostgresEmailDatabase(f.pool));
    expect(await restarted.claim(restartedAt, 2)).toEqual([]);
    const recovered = await outbox();
    expect(recovered[0]).toMatchObject({
      id: leased!.id,
      state: "retry",
      attempts: 1,
      reason: "lease_expired_before_send",
      lease_token: null,
      lease_until: null,
      updated_at: restartedAt,
    });
    expect(recovered[1]).toMatchObject({
      id: sending!.id,
      state: "ambiguous",
      attempts: 1,
      reason: "lease_expired_during_send",
      lease_token: null,
      lease_until: null,
      updated_at: restartedAt,
    });
    const [retried] = await restarted.claim(retryAt, 2);
    expect(retried).toMatchObject({
      id: leased!.id,
      attempts: 2,
      state: "leased",
      updatedAt: retryAt.toISOString(),
    });
    expect(retried!.leaseToken).not.toBe(leased!.leaseToken);
    expect(await restarted.markSending(leased!.id, leased!.leaseToken, retryAt)).toBe(false);
    expect(await restarted.finish(leased!.id, leased!.leaseToken, "accepted", null, retryAt)).toBe(
      false
    );
    expect(
      await restarted.finish(sending!.id, sending!.leaseToken, "accepted", null, retryAt)
    ).toBe(false);
    expect(await restarted.markSending(retried!.id, retried!.leaseToken, retryAt)).toBe(true);
    expect(
      await restarted.finish(retried!.id, retried!.leaseToken, "accepted", null, retryAt)
    ).toBe(true);
    expect(await restarted.claim(new Date(+retryAt + 86400000), 10)).toEqual([]);
    expect((await outbox()).map((row) => [row.state, row.attempts])).toEqual([
      ["accepted", 2],
      ["ambiguous", 1],
    ]);
  });

  it("honours live leases and retry availability, and makes exhausted attempts terminal", async () => {
    const store = createEmailStore(db);
    for (const key of [
      "live-lease",
      "queued-exhausted",
      "retry-exhausted",
      "leased-exhausted",
      "future-retry",
    ])
      await store.enqueue(event(key));
    const rows = await outbox(),
      future = new Date(+now + 60000);
    await f.pool.query(
      "UPDATE email_outbox SET state='leased',lease_token='live-token',lease_until=$1,attempts=1 WHERE id=$2",
      [future, rows[0]!.id]
    );
    await f.pool.query("UPDATE email_outbox SET attempts=5 WHERE id=$1", [rows[1]!.id]);
    await f.pool.query("UPDATE email_outbox SET state='retry',attempts=5 WHERE id=$1", [
      rows[2]!.id,
    ]);
    await f.pool.query(
      "UPDATE email_outbox SET state='leased',lease_token='dead-token',lease_until=$1,attempts=5 WHERE id=$2",
      [now, rows[3]!.id]
    );
    await f.pool.query("UPDATE email_outbox SET state='retry',available_at=$1 WHERE id=$2", [
      future,
      rows[4]!.id,
    ]);
    expect(await store.claim(now, 10)).toEqual([]);
    const recovered = await outbox();
    expect(recovered.map((row) => row.state)).toEqual([
      "leased",
      "failed",
      "failed",
      "failed",
      "retry",
    ]);
    expect(
      recovered
        .slice(1, 4)
        .every(
          (row) =>
            row.reason === "retry_limit_reached" &&
            row.attempts === 5 &&
            row.lease_token === null &&
            row.lease_until === null
        )
    ).toBe(true);
    expect(await store.markSending(rows[0]!.id, "wrong-token", now)).toBe(false);
    expect(await store.markSending(rows[0]!.id, "live-token", future)).toBe(false);
    expect(await store.finish(rows[0]!.id, "wrong-token", "retry", "synthetic", now, future)).toBe(
      false
    );
    for (const limit of [0, -1, 1.5, 11])
      await expect(store.claim(now, limit)).rejects.toThrow("Invalid claim limit");
  });

  it("rolls back all claim/recovery changes when an actual SQL lease write fails", async () => {
    await enqueueEmail(f.pool, event("lease-write-fails"));
    await enqueueEmail(f.pool, event("recover-rolled-back"));
    const rows = await outbox();
    await f.pool.query(
      "UPDATE email_outbox SET state='sending',lease_token='dead-token',lease_until=$1 WHERE id=$2",
      [now, rows[1]!.id]
    );
    const before = await outbox();
    await installEmailFailureTrigger(
      f.pool,
      "email_claim_fail",
      "email_outbox",
      "UPDATE",
      "Synthetic email lease failure",
      "NEW.state = 'leased'"
    );
    try {
      await expect(createEmailStore(db).claim(now)).rejects.toMatchObject({
        code: "P0001",
        message: "Synthetic email lease failure",
      });
      expect(await outbox()).toEqual(before);
    } finally {
      await removeEmailFailureTrigger(f.pool, "email_claim_fail", "email_outbox");
    }
  });

  it("reads disabled defaults without writing configuration or audits", async () => {
    expect(await createEmailAdminStore(db).read()).toEqual({
      events: EVENT_TYPES.map(defaultEvent),
      template: defaultTemplate(),
    });
    expect(await settingsSnapshot()).toEqual({ settings: [], audits: [] });
  });

  it("uses the parameterized ORM adapter for secure settings writes and leased completion", async () => {
    const adapter = drizzleDatabase(),
      settings = createEmailAdminStore(adapter),
      store = createEmailStore(adapter);
    const updated = await settings.saveTemplate(
      { ...defaultTemplate(), brandName: "Synthetic ORM Brand" },
      "synthetic.admin"
    );
    expect((await settings.read()).template).toEqual(updated);
    expect((await settingsSnapshot()).audits[0]).toMatchObject({
      version: 2,
      actor_employee_id: adminId,
      after_value: updated,
    });
    await store.enqueue(event("orm-worker"));
    const [claimed] = await store.claim(now);
    expect(await store.markSending(claimed!.id, claimed!.leaseToken, now)).toBe(true);
    expect(await store.finish(claimed!.id, claimed!.leaseToken, "preview", null, now)).toBe(true);
    expect((await store.deliveries())[0]).toMatchObject({
      state: "preview",
      updatedAt: now.toISOString(),
      createdAt: now.toISOString(),
    });
  });

  it.each(["event", "template"] as const)(
    "commits %s version, actor, timestamps and exact before/after audit atomically",
    async (kind) => {
      const store = createEmailAdminStore(db);
      const initial = kind === "event" ? defaultEvent("screen_cvs") : defaultTemplate();
      const input =
        kind === "event"
          ? { ...defaultEvent("screen_cvs"), enabled: true }
          : { ...defaultTemplate(), brandName: "Synthetic Brand" };
      const save = (target: EmailAdminStore, payload: unknown, actor: string) =>
        kind === "event"
          ? target.saveEvent("screen_cvs", payload, actor)
          : target.saveTemplate(payload, actor);
      const start = Date.now(),
        after = await save(store, input, "synthetic.admin"),
        end = Date.now();
      const snapshot = await settingsSnapshot();
      expect(snapshot.settings).toHaveLength(1);
      expect(snapshot.audits).toHaveLength(1);
      const stored = { ...after } as Record<string, unknown>;
      delete stored.type;
      delete stored.version;
      expect(snapshot.settings[0]).toMatchObject({
        setting_key: kind === "event" ? "screen_cvs" : "template",
        version: 2,
        updated_by_employee_id: adminId,
      });
      expect(snapshot.settings[0]!.value).toEqual(stored);
      expect(snapshot.audits[0]).toMatchObject({
        setting_key: snapshot.settings[0]!.setting_key,
        version: 2,
        actor_employee_id: adminId,
        before_value: initial,
        after_value: after,
        created_at: snapshot.settings[0]!.updated_at,
      });
      expect(+snapshot.settings[0]!.updated_at).toBeGreaterThanOrEqual(start);
      expect(+snapshot.settings[0]!.updated_at).toBeLessThanOrEqual(end);
      const read = await store.read();
      expect(
        kind === "event" ? read.events.find((row) => row.type === "screen_cvs") : read.template
      ).toEqual(after);
      await expect(save(store, input, "stale.admin")).rejects.toBeInstanceOf(EmailSettingConflict);
      expect(await settingsSnapshot()).toEqual(snapshot);
      await save(store, { ...after, version: 2 }, "second.admin");
      const latest = await settingsSnapshot();
      expect(latest.settings[0]).toMatchObject({
        version: 3,
        updated_by_employee_id: actorIds.get("second.admin"),
      });
      expect(latest.settings[0]!.value).toEqual(stored);
      expect(latest.audits[1]).toMatchObject({
        version: 3,
        actor_employee_id: actorIds.get("second.admin"),
        before_value: after,
        after_value: { ...after, version: 3 },
      });
    }
  );

  it.each(["event", "template"] as const)(
    "rolls back first-insert defaults and existing %s metadata when its actual audit insert fails",
    async (kind) => {
      const store = createEmailAdminStore(db);
      const input =
        kind === "event"
          ? { ...defaultEvent("screen_cvs"), enabled: true }
          : { ...defaultTemplate(), brandName: "Synthetic Brand" };
      const save = (payload: unknown) =>
        kind === "event"
          ? store.saveEvent("screen_cvs", payload, "synthetic.admin")
          : store.saveTemplate(payload, "synthetic.admin");
      for (const existing of [false, true]) {
        const payload = existing ? await save(input) : input;
        const before = await settingsSnapshot();
        await installEmailFailureTrigger(
          f.pool,
          "email_audit_fail",
          "email_setting_audit",
          "INSERT",
          "Synthetic email audit failure"
        );
        try {
          await expect(save(payload)).rejects.toMatchObject({
            code: "P0001",
            message: "Synthetic email audit failure",
          });
          expect(await settingsSnapshot()).toEqual(before);
        } finally {
          await removeEmailFailureTrigger(f.pool, "email_audit_fail", "email_setting_audit");
        }
      }
    }
  );

  it.each(["event", "template"] as const)(
    "serialises two independent administrators saving the same new %s version under actual transaction locks",
    async (kind) => {
      const input =
        kind === "event"
          ? { ...defaultEvent("screen_cvs"), enabled: true }
          : { ...defaultTemplate(), brandName: "Synthetic Brand" };
      const save = (target: EmailAdminStore, actor: string) =>
        kind === "event"
          ? target.saveEvent("screen_cvs", input, actor)
          : target.saveTemplate(input, actor);
      const gate = gateCommit(db),
        pool2 = independentPool();
      const first = save(createEmailAdminStore(gate.database), "first.admin");
      let second: Promise<unknown> | undefined;
      try {
        await Promise.race([
          gate.holding,
          first.then(() => {
            throw new Error("Save did not reach the commit gate");
          }),
        ]);
        second = save(
          createEmailAdminStore(createPostgresEmailDatabase(pool2)),
          "second.admin"
        ).then(
          (value) => ({ value, error: null }),
          (error: unknown) => ({ value: null, error })
        );
        let observedWait = false;
        for (let attempt = 0; attempt < 100; attempt++) {
          const { rows: waits } = await f.pool.query(
            "SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND cardinality(pg_blocking_pids(pid)) > 0"
          );
          if (waits.length) {
            observedWait = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        expect(observedWait).toBe(true);
        gate.release();
        await first;
        expect(await second).toEqual({ value: null, error: expect.any(EmailSettingConflict) });
        const snapshot = await settingsSnapshot();
        expect(snapshot.settings).toHaveLength(1);
        expect(snapshot.audits).toHaveLength(1);
        expect(snapshot.settings[0]).toMatchObject({
          version: 2,
          updated_by_employee_id: actorIds.get("first.admin"),
        });
        expect(snapshot.audits[0]).toMatchObject({
          version: 2,
          actor_employee_id: actorIds.get("first.admin"),
        });
      } finally {
        gate.release();
        try {
          await Promise.allSettled(second ? [first, second] : [first]);
        } finally {
          await pool2.end();
        }
      }
    },
    15000
  );

  it.each(["event", "template"] as const)(
    "accepts case-only authenticated %s administrators and persists their numeric identity",
    async (kind) => {
      const store = createEmailAdminStore(db);
      const result =
        kind === "event"
          ? await store.saveEvent("screen_cvs", defaultEvent("screen_cvs"), "SYNTHETIC.ADMIN")
          : await store.saveTemplate(defaultTemplate(), "SYNTHETIC.ADMIN");
      expect(result.version).toBe(2);
      const snapshot = await settingsSnapshot();
      expect(snapshot.settings).toHaveLength(1);
      expect(snapshot.settings[0]!.updated_by_employee_id).toBe(adminId);
      expect(snapshot.audits).toHaveLength(1);
      expect(snapshot.audits[0]!.actor_employee_id).toBe(adminId);
      expect(
        (
          await f.database
            .select({ namecode: employees.namecode })
            .from(employees)
            .where(eq(employees.id, adminId))
        )[0]!.namecode
      ).toBe("synthetic.admin");
    }
  );

  it.each(["event", "template"] as const)(
    "denies missing, disabled, revoked, padded and accent-folded %s actors without settings or audit changes",
    async (kind) => {
      const store = createEmailAdminStore(db);
      for (const existing of [false, true]) {
        const input = kind === "event" ? defaultEvent("screen_cvs") : defaultTemplate();
        const payload = existing
          ? await (kind === "event"
              ? store.saveEvent("screen_cvs", input, "synthetic.admin")
              : store.saveTemplate(input, "synthetic.admin"))
          : input;
        const before = await settingsSnapshot();
        for (const actor of [
          "missing.admin",
          "disabled.admin",
          "revoked.admin",
          "synthetic.admin ",
          "synthétic.admin",
        ]) {
          await expect(
            kind === "event"
              ? store.saveEvent("screen_cvs", payload, actor)
              : store.saveTemplate(payload, actor)
          ).rejects.toMatchObject({
            status: 403,
            message: "Administrator access is required to change email settings.",
          });
          expect(await settingsSnapshot()).toEqual(before);
        }
      }
    }
  );

  it.each(["event", "template"] as const)(
    "freshly denies %s settings after a real lock wait lets administrator revocation commit",
    async (kind) => {
      const conn = await f.pool.connect(),
        before = await settingsSnapshot();
      let saving: Promise<unknown> | undefined;
      try {
        await conn.query("BEGIN");
        await conn.query("SELECT id FROM organisation_control WHERE id=1 FOR UPDATE");
        await conn.query("UPDATE employees SET \"securityRole\"='user' WHERE id=$1", [adminId]);
        const store = createEmailAdminStore(db);
        saving = (
          kind === "event"
            ? store.saveEvent("screen_cvs", defaultEvent("screen_cvs"), "synthetic.admin")
            : store.saveTemplate(defaultTemplate(), "synthetic.admin")
        ).then(
          (value) => ({ value, error: null }),
          (error: unknown) => ({ value: null, error })
        );
        let observedWait = false;
        for (let attempt = 0; attempt < 100; attempt++) {
          const { rows: waits } = await f.pool.query(
            "SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND cardinality(pg_blocking_pids(pid)) > 0"
          );
          if (waits.length) {
            observedWait = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        expect(observedWait).toBe(true);
        await conn.query("COMMIT");
      } finally {
        try {
          await conn.query("ROLLBACK");
        } finally {
          conn.release();
        }
        await saving;
      }
      expect(await saving).toEqual({
        value: null,
        error: expect.objectContaining({
          status: 403,
          message: "Administrator access is required to change email settings.",
        }),
      });
      expect(await settingsSnapshot()).toEqual(before);
    },
    15000
  );
});
