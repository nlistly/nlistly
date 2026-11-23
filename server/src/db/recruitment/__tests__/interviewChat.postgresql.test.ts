import express from "express";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { interviewChatFixture } from "../../../__tests__/fixtures/interviewChatFixture.js";
import { createInterviewChatStore } from "../interviewChat.js";
import { createInterviewChatRoutes } from "../../../features/recruitment/interviewChatRoutes.js";
import { createInterviewStore } from "../interviews.js";
import { createDataTransferStore } from "../../transfer/dataTransfer.js";
import * as s from "../../schema.js";

vi.mock("../../index.js", () => ({ db: undefined }));
const url = process.env.POSTGRES_TEST_DATABASE_URL;

describe.skipIf(!url)(
  "private interview chat on owned PostgreSQL (real migrations/router/store)",
  () => {
    let f: Awaited<ReturnType<typeof interviewChatFixture>>;
    let app: express.Express;
    beforeAll(async () => {
      f = await interviewChatFixture(url!);
      app = express();
      app.use(express.json());
      app.use(
        "/api/interviews",
        createInterviewChatRoutes({
          store: createInterviewChatStore(f.database),
          username: (req) => req.get("x-user") ?? "",

          requireAuthentication: (req, res, next) => {
            if (!req.get("x-user")) {
              res.sendStatus(401);
              return;
            }
            next();
          },
        })
      );
      app.use(
        (
          error: Error & { status?: number; code?: string },
          _req: express.Request,
          res: express.Response,
          _next: express.NextFunction
        ) => {
          res.status(error.status ?? 500).json({ error: error.message, code: error.code });
        }
      );
    }, 120000);
    afterAll(async () => {
      await f?.cleanup();
    });
    beforeEach(async () => {
      await f.database.delete(s.interviewChatMessages);
      await f.database
        .update(s.interviewPanelMembers)
        .set({ published: false, lastReadChatMessageId: 0 });
    });
    const base = () => `/api/interviews/${f.first.interview}/chat`;

    it.each(["user", "recruiter", "manager", "admin"])(
      "scopes %s reads to actual membership, not role or guessed interview IDs",
      async (role) => {
        const own = await request(app).get(base()).set("x-user", `panel-${role}`).expect(200);
        expect(own.headers["cache-control"]).toBe("no-store");
        expect(own.body).toMatchObject({ canSend: true, unreadCount: 0, hasMore: false });
        await request(app).get(base()).set("x-user", `other-${role}`).expect(404);
        await request(app)
          .get(`/api/interviews/${f.second.interview}/chat`)
          .set("x-user", `panel-${role}`)
          .expect(404);
      }
    );

    it("persists a plain-text message, shares it only with that panel and deduplicates retries", async () => {
      const payload = {
        body: "  Ask about ownership <script>alert(1)</script>  ",
        clientMessageId: randomUUID(),
      };
      const sent = await request(app)
        .post(base())
        .set("x-user", "panel-user")
        .send(payload)
        .expect(201);
      expect(sent.body).toMatchObject({
        body: payload.body.trim(),
        employeeId: f.staff["panel-user"],
        interviewId: f.first.interview,
      });
      const replay = await request(app)
        .post(base())
        .set("x-user", "panel-user")
        .send(payload)
        .expect(201);
      expect(replay.body).toEqual(sent.body);
      const stored = await f.database.select().from(s.interviewChatMessages);
      expect(stored).toHaveLength(1);
      const read = await request(app).get(base()).set("x-user", "panel-manager").expect(200);
      expect(read.body.messages).toEqual([sent.body]);
      expect(read.body.unreadCount).toBe(1);
      const other = await request(app)
        .get(`/api/interviews/${f.second.interview}/chat`)
        .set("x-user", "other-user")
        .expect(200);
      expect(other.body.messages).toEqual([]);
    });
    it("persists a self-only read cursor and rejects messages from another interview", async () => {
      const db = f.database;
      const id = Number(
        (
          await db
            .insert(s.interviewChatMessages)
            .values({
              interviewId: f.first.interview,
              employeeId: f.staff["panel-user"]!,
              body: "First",
              clientMessageId: randomUUID(),
            })
            .returning()
        )[0].id
      );
      const other = Number(
        (
          await db
            .insert(s.interviewChatMessages)
            .values({
              interviewId: f.second.interview,
              employeeId: f.staff["other-user"]!,
              body: "Secret other interview",
              clientMessageId: randomUUID(),
            })
            .returning()
        )[0].id
      );
      await request(app)
        .post(`${base()}/read`)
        .set("x-user", "panel-manager")
        .send({ messageId: id })
        .expect(200);
      expect(
        await createInterviewChatStore(db).list(f.first.interview, "panel-manager", 0)
      ).toMatchObject({ lastReadMessageId: id, unreadCount: 0 });
      await request(app)
        .post(`${base()}/read`)
        .set("x-user", "panel-manager")
        .send({ messageId: other })
        .expect(400);
      expect(
        (await createInterviewChatStore(db).list(f.first.interview, "panel-recruiter", 0))!
          .unreadCount
      ).toBe(1);
    });
    it.each(["user", "recruiter", "manager", "admin"])(
      "refuses %s cross-panel writes and read acknowledgements",
      async (role) => {
        await request(app)
          .post(base())
          .set("x-user", `other-${role}`)
          .send({ body: "Forbidden", clientMessageId: randomUUID() })
          .expect(404);
        await request(app)
          .post(`${base()}/read`)
          .set("x-user", `other-${role}`)
          .send({ messageId: 1 })
          .expect(404);
        expect(await f.database.select().from(s.interviewChatMessages)).toEqual([]);
      }
    );
    it("locks only the completed sender while retaining their history and other panelists' messaging", async () => {
      const payload = { body: "Before completion", clientMessageId: randomUUID() };
      await request(app).post(base()).set("x-user", "panel-user").send(payload).expect(201);
      expect(
        await createInterviewStore(f.database).publishNotes(
          f.first.interview,
          f.staff["panel-user"]!,
          null,
          "panel-user"
        )
      ).toBe(true);
      await request(app)
        .post(base())
        .set("x-user", "panel-user")
        .send({ ...payload, clientMessageId: randomUUID() })
        .expect(409);
      const history = await request(app).get(base()).set("x-user", "panel-user").expect(200);
      expect(history.body.canSend).toBe(false);
      expect(history.body.messages).toHaveLength(1);
      await request(app)
        .post(base())
        .set("x-user", "panel-manager")
        .send({ body: "Still participating", clientMessageId: randomUUID() })
        .expect(201);
    });
    it("rechecks revocation and invalid self-panel membership on each read/write", async () => {
      const db = f.database,
        actor = f.staff["panel-user"]!;
      for (const change of ["disabled", "role", "candidate"] as const) {
        if (change === "disabled")
          await db.update(s.employees).set({ disabled: true }).where(eq(s.employees.id, actor));
        if (change === "role")
          await db.update(s.employees).set({ securityRole: null }).where(eq(s.employees.id, actor));
        if (change === "candidate")
          await db
            .update(s.applicantProfiles)
            .set({ employeeId: actor })
            .where(eq(s.applicantProfiles.id, f.first.profile));
        try {
          await request(app).get(base()).set("x-user", "panel-user").expect(404);
          await request(app)
            .post(base())
            .set("x-user", "panel-user")
            .send({ body: "Denied", clientMessageId: randomUUID() })
            .expect(change === "candidate" ? 404 : 403);
        } finally {
          await db
            .update(s.employees)
            .set({ disabled: false, securityRole: "user" })
            .where(eq(s.employees.id, actor));
          await db
            .update(s.applicantProfiles)
            .set({ employeeId: null })
            .where(eq(s.applicantProfiles.id, f.first.profile));
        }
      }
      await db
        .delete(s.interviewPanelMembers)
        .where(
          and(
            eq(s.interviewPanelMembers.interviewId, f.first.interview),
            eq(s.interviewPanelMembers.employeeId, actor)
          )
        );
      try {
        await request(app).get(base()).set("x-user", "panel-user").expect(404);
        await request(app)
          .post(base())
          .set("x-user", "panel-user")
          .send({ body: "Removed", clientMessageId: randomUUID() })
          .expect(404);
      } finally {
        await db
          .insert(s.interviewPanelMembers)
          .values({ interviewId: f.first.interview, employeeId: actor })
          .returning();
      }
    });
    it("pages deterministically, excludes own messages from unread and never moves a read cursor backwards", async () => {
      const db = f.database;
      await db
        .insert(s.interviewChatMessages)
        .values(
          Array.from({ length: 103 }, (_, index) => ({
            interviewId: f.first.interview,
            employeeId: f.staff[index === 102 ? "panel-manager" : "panel-user"]!,
            body: `Message ${index}`,
            clientMessageId: randomUUID(),
          }))
        )
        .returning();
      const store = createInterviewChatStore(db),
        first = (await store.list(f.first.interview, "panel-manager", 0))!;
      expect(first.messages).toHaveLength(100);
      expect(first.hasMore).toBe(true);
      expect(first.unreadCount).toBe(102);
      const next = (await store.list(
        f.first.interview,
        "panel-manager",
        first.messages.at(-1)!.id
      ))!;
      expect(next.messages).toHaveLength(3);
      expect(next.hasMore).toBe(false);
      const ids = [...first.messages, ...next.messages].map((message) => message.id);
      expect(new Set(ids).size).toBe(103);
      expect(ids).toEqual([...ids].sort((a, b) => a - b));
      const latest = ids.at(-1)!;
      expect(await store.markRead(f.first.interview, "panel-manager", latest)).toBe(latest);
      expect(await store.markRead(f.first.interview, "panel-manager", ids[0]!)).toBe(latest);
      expect((await store.list(f.first.interview, "panel-manager", 0))!.unreadCount).toBe(0);
    });
    it("limits bursts without duplicating a committed retry or accepting a changed retry body", async () => {
      const store = createInterviewChatStore(f.database),
        payload = { body: "Once", clientMessageId: randomUUID() };
      const [first, retry] = await Promise.all([
        store.send(f.first.interview, "panel-user", payload),
        store.send(f.first.interview, "panel-user", payload),
      ]);
      expect(first).toEqual(retry);
      await expect(
        store.send(f.first.interview, "panel-user", { ...payload, body: "Changed" })
      ).rejects.toMatchObject({ status: 409 });
      await f.database
        .insert(s.interviewChatMessages)
        .values(
          Array.from({ length: 19 }, () => ({
            interviewId: f.first.interview,
            employeeId: f.staff["panel-user"]!,
            body: "Burst",
            clientMessageId: randomUUID(),
          }))
        )
        .returning();
      await expect(
        store.send(f.first.interview, "panel-user", {
          body: "Too many",
          clientMessageId: randomUUID(),
        })
      ).rejects.toMatchObject({ status: 429 });
      expect(await store.send(f.first.interview, "panel-user", payload)).toEqual(first);
    });
    it("serializes actual note completion ahead of a queued send (observed engine waiters)", async () => {
      const blocker = await f.pool.connect();
      const outcomes: Promise<unknown>[] = [];
      async function waitFor(count: number) {
        for (let attempt = 0; attempt < 100; attempt++) {
          const { rows: rows } = await f.pool.query(
            "SELECT DISTINCT waiting.pid AS id, relation.name AS \"tableName\" FROM pg_stat_activity waiting CROSS JOIN LATERAL (SELECT substring(waiting.query from '(?i)(?:from|into|update) \"?([a-z_]+)') AS name) relation WHERE waiting.datname=$1 AND waiting.wait_event_type='Lock' AND cardinality(pg_blocking_pids(waiting.pid))>0 AND relation.name IN ('interviews','organisation_control')",
            [f.schemaName]
          );
          const waits = rows as Array<{ id: string; tableName: string }>;
          if (
            waits.some((row) => row.tableName === "interviews") &&
            new Set(waits.map((row) => String(row.id))).size >= count
          )
            return;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        throw new Error("Expected actual PostgreSQL chat/publication waiters");
      }
      try {
        await blocker.query("BEGIN");
        await blocker.query("SELECT id FROM interviews WHERE id=$1 FOR UPDATE", [
          f.first.interview,
        ]);
        const completing = createInterviewStore(f.database).publishNotes(
          f.first.interview,
          f.staff["panel-user"]!,
          null,
          "panel-user"
        );
        outcomes.push(completing);
        await waitFor(1);
        const sending = createInterviewChatStore(f.database)
          .send(f.first.interview, "panel-user", {
            body: "Cannot pass completion",
            clientMessageId: randomUUID(),
          })
          .catch((error) => error as unknown);
        outcomes.push(sending);
        await waitFor(2);
        await blocker.query("COMMIT");
        expect(await completing).toBe(true);
        expect(await sending).toMatchObject({ status: 409, code: "chat_read_only" });
        expect(await f.database.select().from(s.interviewChatMessages)).toEqual([]);
      } finally {
        await blocker.query("ROLLBACK");
        blocker.release();
        await Promise.allSettled(outcomes);
      }
    });
    it("includes persisted chat and read markers in the administrator's sensitive backup", async () => {
      await request(app)
        .post(base())
        .set("x-user", "panel-user")
        .send({ body: "Retained backup message", clientMessageId: randomUUID() })
        .expect(201);
      const backup = await createDataTransferStore(f.database).exportSensitive("other-admin");
      const chat = backup.datasets.find(
        (dataset) => dataset.filename === "interview_chat_messages.csv"
      )!;
      expect(chat.rows).toHaveLength(1);
      expect(chat.rows[0]).toMatchObject({
        body: "Retained backup message",
        employeeId: f.staff["panel-user"],
      });
      expect(
        backup.datasets.find((dataset) => dataset.filename === "interview_panel_members.csv")!
          .columns
      ).toContain("lastReadChatMessageId");
      expect(backup.manifest.find((dataset) => dataset.filename === chat.filename)!.rows).toBe(1);
    });
    it("rolls back chat deletion with a failed cancellation audit", async () => {
      await request(app)
        .post(base())
        .set("x-user", "panel-user")
        .send({ body: "Keep on failed cancellation", clientMessageId: randomUUID() })
        .expect(201);
      const before = await f.database.select().from(s.interviewChatMessages);
      await f.pool.query(
        "CREATE OR REPLACE FUNCTION chat_cancel_audit_fail_function() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN RAISE EXCEPTION USING MESSAGE='Synthetic chat cancellation audit failure', ERRCODE='P0001'; RETURN NEW; END $fixture$; CREATE TRIGGER chat_cancel_audit_fail BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION chat_cancel_audit_fail_function()"
      );
      try {
        await expect(
          createInterviewStore(f.database).cancel(f.first.application, "technical", "other-admin")
        ).rejects.toMatchObject({
          cause: { message: "Synthetic chat cancellation audit failure" },
        });
        expect(await f.database.select().from(s.interviewChatMessages)).toEqual(before);
      } finally {
        await f.pool.query("DROP TRIGGER chat_cancel_audit_fail ON audit_events");
      }
    });
    it("cancels a booking with its chat atomically instead of leaving a restrictive FK failure", async () => {
      await request(app)
        .post(base())
        .set("x-user", "panel-user")
        .send({ body: "Booking-only discussion", clientMessageId: randomUUID() })
        .expect(201);
      expect(
        await createInterviewStore(f.database).cancel(
          f.first.application,
          "technical",
          "other-admin"
        )
      ).toBe("cancelled");
      expect(await f.database.select().from(s.interviewChatMessages)).toEqual([]);
      expect(
        await createInterviewChatStore(f.database).list(f.first.interview, "panel-user", 0)
      ).toBeUndefined();
    });
  }
);
