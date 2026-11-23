import nodemailer from "nodemailer";
import { SMTPServer } from "smtp-server";
import { describe, expect, it } from "vitest";
import { createSmtpService, readEmailConfig } from "../transport.js";

describe.skipIf(process.env.RUN_SMTP_RATE_TESTS !== "1")(
  "real Nodemailer public pool rate limiter",
  () => {
    it.each([
      {
        name: "31st message, real production minute",
        messages: 31,
        rateDelta: 60000,
        minimumMs: 59000,
        maximumMs: 75000,
      },
      {
        name: "151st message, scaled window across the old 50-message connection recycle",
        messages: 151,
        rateDelta: 1000,
        minimumMs: 4800,
        maximumMs: 10000,
      },
    ])(
      "holds $name until the public rate window clears",
      async ({ name, messages, rateDelta, minimumMs, maximumMs }) => {
        const acceptedAt: number[] = [],
          errors: string[] = [];
        let authentications = 0;
        const sink = new SMTPServer({
          secure: false,
          hideSTARTTLS: true,
          authMethods: ["XOAUTH2"],
          onAuth(auth, _session, done) {
            if (auth.accessToken !== "synthetic-rate-token") {
              done(new Error("Unexpected synthetic token"));
              return;
            }
            authentications++;
            done(null, { user: auth.username });
          },
          onData(stream, session, done) {
            const valid =
              session.envelope.rcptTo.length === 1 &&
              session.envelope.rcptTo[0]?.address === "recipient@example.test";
            stream.resume();
            stream.on("end", () => {
              if (!valid) {
                errors.push("invalid_single_recipient");
                done(new Error("Synthetic recipient rejected"));
                return;
              }
              acceptedAt.push(performance.now());
              done();
            });
          },
        });
        sink.on("error", (error) => {
          errors.push(error.name);
        });
        await new Promise<void>((resolve) => sink.listen(0, "127.0.0.1", resolve));
        const address = sink.server.address();
        if (!address || typeof address === "string") throw new Error("Missing owned loopback sink");
        const config = readEmailConfig({
          EMAIL_MODE: "live",
          EMAIL_TENANT_ID: "11111111-1111-4111-8111-111111111111",
          EMAIL_CLIENT_ID: "22222222-2222-4222-8222-222222222222",
          EMAIL_CREDENTIAL_SOURCE: "client_secret",
          EMAIL_CLIENT_SECRET: "fictional-only",
          EMAIL_SMTP_HOST: "smtp.example.test",
          EMAIL_SENDER_ADDRESS: "sender@example.test",
          EMAIL_APP_URL: "https://example.test",
        });
        let factories = 0;
        const service = createSmtpService(config, {
          token: async () => "synthetic-rate-token",
          transportFactory(options) {
            factories++;
            expect(options.pool).toBe(true);
            expect(options.maxConnections).toBe(1);
            expect(options.maxMessages).toBe(Infinity);
            expect(options.rateLimit).toBe(30);
            expect(options.rateDelta).toBe(60000);
            expect(options.socketTimeout).toBe(config.socketTimeout + 60000);
            expect(options.requireTLS).toBe(true);
            expect(options.tls).toMatchObject({ rejectUnauthorized: true, minVersion: "TLSv1.2" });
            return nodemailer.createTransport({
              ...options,
              host: "127.0.0.1",
              port: address.port,
              secure: false,
              requireTLS: false,
              ignoreTLS: true,
              rateDelta,
            });
          },
        });
        const send = (id: number) =>
          service.send({
            to: "recipient@example.test",
            messageId: `<rate-${id}@example.test>`,
            subject: "Synthetic rate boundary",
            html: "<p>Fictional only</p>",
            text: "Fictional only",
            logo: null,
          });
        let pending: ReturnType<typeof send> | undefined;
        let deadline: ReturnType<typeof setTimeout> | undefined;
        try {
          for (let id = 1; id < messages; id++)
            expect(await send(id)).toEqual({ state: "accepted" });
          const waitingAt = performance.now();
          let settled = false;
          pending = send(messages).then((result) => {
            settled = true;
            return result;
          });
          await new Promise((resolve) => setTimeout(resolve, 500));
          expect(acceptedAt).toHaveLength(messages - 1);
          expect(settled).toBe(false);
          const result = await Promise.race([
            pending,
            new Promise<never>((_resolve, reject) => {
              deadline = setTimeout(
                () => reject(new Error("Loopback rate wait exceeded 75s")),
                75000
              );
            }),
          ]);
          expect(result).toEqual({ state: "accepted" });
          expect(acceptedAt).toHaveLength(messages);
          expect(factories).toBe(1);
          const windowElapsedMs = acceptedAt[messages - 1]! - acceptedAt[0]!;
          const pendingWaitMs = performance.now() - waitingAt;
          expect(windowElapsedMs).toBeGreaterThanOrEqual(minimumMs);
          expect(windowElapsedMs).toBeLessThan(maximumMs);
          expect(pendingWaitMs).toBeLessThan(300000);
          expect(errors).toEqual([]);
          expect(authentications).toBe(1);
          console.info(
            "EMAIL-LOGIC-002 real pool pacing",
            JSON.stringify({
              name,
              messages: acceptedAt.length,
              factories,
              authentications,
              windowElapsedMs,
              pendingWaitMs,
              rateLimit: 30,
              rateDeltaMs: rateDelta,
              productionWindow: rateDelta === 60000,
              boundary:
                "real clock, public Nodemailer pool and SMTP/MIME to owned plaintext loopback; fake token, NOT SQL/TLS/Microsoft/global quota/final delivery proof",
            })
          );
        } finally {
          if (deadline) clearTimeout(deadline);
          service.close();
          await pending?.catch(() => {});
          await new Promise<void>((resolve) => sink.close(() => resolve()));
          expect(sink.server.listening).toBe(false);
          console.info(
            "EMAIL rate listener cleanup",
            JSON.stringify({ listening: sink.server.listening })
          );
        }
      },
      100000
    );
  }
);
