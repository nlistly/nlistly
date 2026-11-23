import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import nodemailer from "nodemailer";
import { SMTPServer } from "smtp-server";
import { Client } from "pg";
import type { RequestHandler } from "express";
import { createRecruitmentPostgresFixture } from "../../__tests__/fixtures/recruitmentPostgres.js";
import * as s from "../../db/schema.js";
import { createEmployeeStore } from "../../db/people/employees.js";
import { createApp } from "../../http/app.js";
import { createNotificationDomain } from "../domain.js";
import { createEmailStore, createPostgresEmailDatabase, type EmailStore } from "../store.js";
import { createEmailAdminStore } from "../settingsStore.js";
import { createEmailScheduler } from "../scheduler.js";
import { createEmailWorker } from "../worker.js";
import { createNotificationLoop } from "../runtime.js";
import { createSmtpService, readEmailConfig } from "../transport.js";
import { defaultEvent, defaultTemplate } from "../settings.js";
import { seedEmailPostgresFixture } from "../../__tests__/fixtures/postgresql.fixture.js";

vi.mock("../../db/index.js", () => ({ db: {}, checkDatabase: async () => false }));
const url = process.env.POSTGRES_TEST_DATABASE_URL;
const timeZone = "Australia/Adelaide";

describe.skipIf(!url)(
  "notification runtime on owned PostgreSQL plus synthetic loopback SMTP",
  () => {
    let f: Awaited<ReturnType<typeof createRecruitmentPostgresFixture>>;
    beforeAll(async () => {
      f = await createRecruitmentPostgresFixture(url!);
      await seedEmailPostgresFixture(f.database);
      await f.database.insert(s.employees).values(
        Array.from({ length: 1200 }, (_, i) => ({
          id: i + 1,
          namecode: `synthetic.panel.${i + 1}`,
          firstName: "Synthetic",
          lastName: `Person ${i + 1}`,
          securityRole: "user",
          email: `person${i + 1}@example.test`,
          orgUnitId: 1,
        }))
      );
      await f.database.insert(s.employees).values({
        id: 2000,
        namecode: "Synthetic.Admin",
        firstName: "Synthetic",
        lastName: "Admin",
        securityRole: "admin",
        email: "admin@example.test",
        orgUnitId: 1,
      });
      await f.database.insert(s.payBands).values({ id: 1, name: "Synthetic band" });
      await f.database.insert(s.disciplines).values({ id: 1000, name: "Synthetic discipline" });
      await f.database
        .insert(s.competencies)
        .values({ id: 1000, name: "Synthetic qualification", disciplineId: 1000 });
      await f.database.insert(s.roles).values({
        id: 1,
        name: "Synthetic role",
        title: "Synthetic role",
        payBandId: 1,
        competencyId: 1000,
      });
      await f.database.insert(s.locations).values({
        id: 1,
        name: "Synthetic office",
        timeZone,
        opensAt: "09:00:00",
        closesAt: "17:00:00",
      });
      await f.database
        .insert(s.locationRooms)
        .values({ id: 1, locationId: 1, name: "Synthetic room" });
      await f.database
        .insert(s.rarStatuses)
        .values({ id: 1, name: "Synthetic open", sortOrder: 0, stage: "in_progress" });
      await f.database
        .insert(s.applicantProfiles)
        .values({ id: 1, firstName: "Synthetic", lastName: "Applicant" });
      await f.database.insert(s.rars).values({
        id: 1,
        link: "SYNTHETIC-LOAD",
        roleId: 1,
        quantity: 1,
        locationId: 1,
        statusId: 1,
        orgUnitId: 1,
        createdByEmployeeId: 2000,
      });
      const { rows: states } = await f.pool.query(
        'SELECT id FROM workflow_states ORDER BY "sortOrder" LIMIT 1'
      );
      await f.database
        .insert(s.rarApplicants)
        .values({ id: 1, rarId: 1, applicantProfileId: 1, workflowStateId: Number(states[0]!.id) });
      await f.database.insert(s.interviews).values({
        id: 1,
        rarApplicantId: 1,
        interviewTypeId: 1,
        roomId: 1,
        scheduledAt: new Date(Date.now() - 86400000),
      });
      await f.database.insert(s.interviewPanelMembers).values(
        Array.from({ length: 1200 }, (_, i) => ({
          interviewId: 1,
          employeeId: i + 1,
          published: false,
        }))
      );
      const { rows: metadata } = await f.pool.query(
        "SELECT VERSION() AS version, current_database() AS owned_schema, (SELECT COUNT(*) FROM drizzle.__drizzle_migrations) AS applied_migrations"
      );
      console.info("EMAIL throughput owned engine", JSON.stringify(metadata[0]));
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
        console.info(
          "EMAIL throughput cleanup",
          JSON.stringify({ schema: f.schemaName, ...rows[0] })
        );
      } finally {
        await verifier.end();
      }
    }, 30000);

    it("accepts all 2400 on-time daily/digest messages using actual SQL domain/settings/queue and serial SMTP", async () => {
      const at = new Date();
      const time = new Intl.DateTimeFormat("en-GB", {
        timeZone,
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }).format(at);
      const settings = createEmailAdminStore(createPostgresEmailDatabase(f.pool));
      await settings.saveEvent(
        "publish_notes",
        {
          ...defaultEvent("publish_notes"),
          enabled: true,
          cadence: "daily",
          includeInDigest: true,
          time,
        },
        "synthetic.admin"
      );
      await settings.saveTemplate(
        { ...defaultTemplate(), digest: { cadence: "daily", time, weekday: 1 } },
        "synthetic.admin"
      );
      const loadSettings = async () => ({ ...(await settings.read()), timeZone });
      const domain = createNotificationDomain(f.database);
      let received = 0,
        activeData = 0,
        maximumData = 0,
        authenticated = 0;
      const messageIds = new Set<string>();
      const sink = new SMTPServer({
        secure: false,
        hideSTARTTLS: true,
        authMethods: ["XOAUTH2"],
        onAuth(auth, _session, done) {
          authenticated++;
          if (auth.accessToken !== "synthetic-loopback-token") {
            sinkErrors.push("unexpected_synthetic_token");
            done(new Error("Synthetic authentication rejected"));
            return;
          }
          done(null, { user: auth.username });
        },
        onData(stream, session, done) {
          maximumData = Math.max(maximumData, ++activeData);
          let mime = "";
          if (
            session.envelope.rcptTo.length !== 1 ||
            !/^person[0-9]+@example\.test$/.test(session.envelope.rcptTo[0]?.address ?? "")
          )
            sinkErrors.push("unexpected_synthetic_recipient");
          stream.on("data", (chunk) => {
            mime += chunk.toString();
          });
          stream.on("end", () => {
            const id = /^Message-ID:\s*(<[^>]+>)/im.exec(mime)?.[1];
            if (id) messageIds.add(id);
            else sinkErrors.push("missing_message_id");
            setTimeout(() => {
              received++;
              activeData--;
              done();
            }, 5);
          });
        },
      });
      const sinkErrors: string[] = [];
      sink.on("error", (error) => {
        sinkErrors.push(error.name);
      });
      await new Promise<void>((resolve) => sink.listen(0, "127.0.0.1", resolve));
      const address = sink.server.address();
      if (!address || typeof address === "string") throw new Error("No owned SMTP listener");
      const cfg = readEmailConfig({
        EMAIL_MODE: "live",
        EMAIL_TENANT_ID: "11111111-1111-4111-8111-111111111111",
        EMAIL_CLIENT_ID: "22222222-2222-4222-8222-222222222222",
        EMAIL_CREDENTIAL_SOURCE: "client_secret",
        EMAIL_CLIENT_SECRET: "fictional-only",
        EMAIL_SMTP_HOST: "smtp.example.test",
        EMAIL_SENDER_ADDRESS: "sender@example.test",
        EMAIL_APP_URL: "https://example.test",
      });
      let transportCreations = 0;
      const service = createSmtpService(cfg, {
        token: async () => "synthetic-loopback-token",
        transportFactory(options) {
          transportCreations++;
          expect(options.requireTLS).toBe(true);
          expect(options.tls?.rejectUnauthorized).toBe(true);
          expect(options.pool).toBe(true);
          expect(options.rateLimit).toBe(30);
          expect(options.rateDelta).toBe(60000);
          return nodemailer.createTransport({
            ...options,
            host: "127.0.0.1",
            port: address.port,
            secure: false,
            requireTLS: false,
            ignoreTLS: true,
            rateLimit: 0,
          });
        },
      });
      let activeSends = 0,
        maximumSends = 0,
        finished = 0,
        claimed = 0;
      const claimMs: number[] = [],
        smtpMs: number[] = [],
        leases = new Set<string>();
      let complete!: () => void;
      const completed = new Promise<void>((resolve) => {
        complete = resolve;
      });
      const base = createEmailStore(createPostgresEmailDatabase(f.pool));
      const store: EmailStore = {
        ...base,
        async claim(now, limit) {
          expect(limit).toBe(1);
          expect(activeSends).toBe(0);
          const start = performance.now(),
            rows = await base.claim(now, limit);
          claimMs.push(performance.now() - start);
          expect(rows.length).toBeLessThanOrEqual(1);
          for (const row of rows) {
            claimed++;
            expect(leases.has(row.leaseToken)).toBe(false);
            leases.add(row.leaseToken);
          }
          return rows;
        },
        async finish(...args) {
          const result = await base.finish(...args);
          if (result && ++finished === 2400) complete();
          return result;
        },
      };
      const transport = {
        async send(message: Parameters<typeof service.send>[0]) {
          maximumSends = Math.max(maximumSends, ++activeSends);
          const start = performance.now();
          try {
            return await service.send(message);
          } finally {
            smtpMs.push(performance.now() - start);
            activeSends--;
          }
        },
        close: () => service.close(),
      };
      const worker = createEmailWorker({
        mode: "live",
        appUrl: "https://example.test",
        store,
        transport,
        loadSettings,
        revalidate: domain.revalidate,
      });
      const scheduler = createEmailScheduler({
        mode: "live",
        store,
        loadSettings,
        readTasks: domain.readTasks,
      });
      const failures: string[] = [];
      const loop = createNotificationLoop({
        mode: "live",
        scheduler,
        worker,
        onFailure: (operation) => {
          failures.push(operation);
        },
      });
      const started = performance.now();
      let deadline: ReturnType<typeof setTimeout> | undefined;
      try {
        loop.start();
        await Promise.race([
          completed,
          new Promise<never>((_resolve, reject) => {
            deadline = setTimeout(
              () => reject(new Error("Owned SMTP burst exceeded 180s verification budget")),
              180000
            );
          }),
        ]);
        await loop.stop();
        const elapsedMs = performance.now() - started;
        const { rows: states } = await f.pool.query(
          "SELECT state, reason, COUNT(*)::int AS count, MIN(attempts)::int AS minimum_attempts, MAX(attempts)::int AS maximum_attempts FROM email_outbox GROUP BY state,reason"
        );
        const { rows: perPerson } = await f.pool.query(
          "SELECT recipient_id, COUNT(*)::int AS count, COUNT(DISTINCT event_type)::int AS types FROM email_outbox GROUP BY recipient_id"
        );
        expect(states).toEqual([
          expect.objectContaining({
            state: "accepted",
            reason: null,
            count: 2400,
            minimum_attempts: 1,
            maximum_attempts: 1,
          }),
        ]);
        expect(perPerson).toHaveLength(1200);
        expect(perPerson.every((row) => row.count === 2 && row.types === 2)).toBe(true);
        expect({
          received,
          claimed,
          finished,
          uniqueMessageIds: messageIds.size,
          maximumData,
          maximumSends,
          transportCreations,
        }).toEqual({
          received: 2400,
          claimed: 2400,
          finished: 2400,
          uniqueMessageIds: 2400,
          maximumData: 1,
          maximumSends: 1,
          transportCreations: 1,
        });
        expect(authenticated).toBeGreaterThan(0);
        expect(failures).toEqual([]);
        expect(sinkErrors).toEqual([]);
        expect(elapsedMs).toBeLessThan(180000);
        const percentiles = (values: number[]) => {
          const ordered = [...values].sort((a, b) => a - b);
          return {
            count: ordered.length,
            p50: ordered[Math.floor(ordered.length * 0.5)],
            p95: ordered[Math.floor(ordered.length * 0.95)],
            max: ordered.at(-1),
          };
        };
        console.info(
          "EMAIL-LOGIC-001 owned SQL SMTP load",
          JSON.stringify({
            benchmarkRateLimitOverride: 0,
            productionRateLimit: 30,
            productionRateDeltaMs: 60000,
            boundary:
              "actual PostgreSQL/SQL domain/settings/outbox/scheduler/worker/loop + real Nodemailer pooled XOAUTH2/MIME; explicit rateLimit:0 BENCHMARK BYPASS and plaintext synthetic loopback, fake token, 5ms ACK; NOT default pacing, Microsoft quota, TLS or delivery proof",
            people: perPerson.length,
            messages: received,
            states,
            claimed,
            finished,
            uniqueMessageIds: messageIds.size,
            maximumSends,
            maximumData,
            authenticated,
            elapsedMs,
            claimLatencyMs: percentiles(claimMs),
            smtpLatencyMs: percentiles(smtpMs),
            injectedAckDelayMs: 5,
          })
        );
      } finally {
        if (deadline) clearTimeout(deadline);
        await loop.stop();
        service.close();
        await new Promise<void>((resolve) => sink.close(() => resolve()));
        expect(sink.server.listening).toBe(false);
        console.info(
          "EMAIL throughput SMTP listener closed",
          JSON.stringify({ listening: sink.server.listening })
        );
      }
    }, 240000);

    async function identity(username: string) {
      const store = {
        read: vi.fn(async () => ({
          events: [defaultEvent("publish_notes")],
          template: defaultTemplate(),
        })),
        saveEvent: vi.fn(),
        saveTemplate: vi.fn(),
      };
      const deliveries = { deliveries: vi.fn(async () => []) };
      const authenticate: RequestHandler = (req, _res, next) =>
        req.logIn({ uid: username, authorizedByGroupSearch: true }, (error) =>
          next(error ?? undefined)
        );
      const app = createApp({
        authenticate,
        employeeStore: createEmployeeStore(f.database),
        notifications: {
          store,
          deliveries,
          services: {
            mode: "disabled",
            appUrl: "https://example.test",
            getTimeZone: async () => timeZone,
          },
        },
      });
      const agent = request.agent(app);
      await agent
        .post("/api/auth/login")
        .send({ username, password: "fictional-only" })
        .expect(200);
      return { agent, store, deliveries };
    }
    async function reads(fixture: Awaited<ReturnType<typeof identity>>, status: number) {
      await fixture.agent.get("/api/admin/email/settings").expect(status);
      await fixture.agent.get("/api/admin/email/deliveries").expect(status);
      await fixture.agent
        .post("/api/admin/email/preview")
        .send({ type: "publish_notes" })
        .expect(status);
    }

    it("closes EMAIL-SEC-001: case-only active admin is allowed; an existing session loses early mail reads immediately on disable/role revocation", async () => {
      const caller = await identity("sYNTHETIC.aDMIN");
      await reads(caller, 200);
      caller.store.read.mockClear();
      caller.deliveries.deliveries.mockClear();
      await f.pool.query("UPDATE employees SET disabled=true WHERE id=2000");
      try {
        await reads(caller, 403);
        await caller.agent
          .post("/api/admin/email/preview")
          .set("Content-Type", "application/json")
          .send("{" + "x".repeat(300000))
          .expect(403);
        expect(caller.store.read).not.toHaveBeenCalled();
        expect(caller.deliveries.deliveries).not.toHaveBeenCalled();
        await f.pool.query(
          "UPDATE employees SET disabled=false,\"securityRole\"='user' WHERE id=2000"
        );
        await reads(caller, 403);
        expect(caller.store.read).not.toHaveBeenCalled();
        expect(caller.deliveries.deliveries).not.toHaveBeenCalled();
        await f.pool.query("UPDATE employees SET \"securityRole\"='admin' WHERE id=2000");
        await reads(caller, 200);
      } finally {
        await f.pool.query(
          "UPDATE employees SET disabled=false,\"securityRole\"='admin' WHERE id=2000"
        );
      }
    });

    it.each(["Synthetic.Ádmin", "Synthetic.Admin "])(
      "rejects non-case identity alias %s before early mail stores",
      async (username) => {
        const caller = await identity(username);
        await reads(caller, 403);
        expect(caller.store.read).not.toHaveBeenCalled();
        expect(caller.deliveries.deliveries).not.toHaveBeenCalled();
      }
    );
  }
);
