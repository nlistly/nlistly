import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import nodemailer from "nodemailer";
import { SMTPServer } from "smtp-server";
import { describe, expect, it, vi } from "vitest";
import {
  createMsalTokenProvider,
  createSmtpService,
  readEmailConfig,
  type EmailTransport,
} from "../transport.js";

const environment = {
  EMAIL_MODE: "live",
  EMAIL_TENANT_ID: "11111111-1111-4111-8111-111111111111",
  EMAIL_CLIENT_ID: "22222222-2222-4222-8222-222222222222",
  EMAIL_CREDENTIAL_SOURCE: "client_secret",
  EMAIL_CLIENT_SECRET: "fictional-local-only",
  EMAIL_SMTP_HOST: "smtp.example.test",
  EMAIL_SMTP_PORT: "587",
  EMAIL_SENDER_ADDRESS: "sender@example.test",
  EMAIL_SENDER_NAME: "Fictional fixture",
  EMAIL_APP_URL: "https://nlistly.example.test",
};

describe("trusted local STARTTLS and pooled OAuth refresh", () => {
  it("verifies TLS and renews authentication on a replacement connection in the same pool", async () => {
    const directory = mkdtempSync(join(tmpdir(), "nlistly-smtp-trusted-"));
    let sink: SMTPServer | undefined;
    let service: EmailTransport | undefined;
    const realNow = Date.now.bind(Date);
    let advance = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => realNow() + advance);
    try {
      // The key/certificate are generated for this loopback fixture only and
      // never printed, persisted in source, or used for a Microsoft tenant.
      const keyPath = join(directory, "fixture.key"),
        certPath = join(directory, "fixture.crt");
      const certificate = spawnSync(
        "openssl",
        [
          "req",
          "-x509",
          "-newkey",
          "rsa:2048",
          "-nodes",
          "-keyout",
          keyPath,
          "-out",
          certPath,
          "-days",
          "1",
          "-subj",
          "/CN=localhost",
          "-addext",
          "subjectAltName=DNS:localhost,IP:127.0.0.1",
        ],
        {
          cwd: directory,
          env: { PATH: process.env.PATH },
          encoding: "utf8",
          timeout: 15000,
        }
      );
      expect(
        certificate.error?.message,
        "Local certificate tool must be available"
      ).toBeUndefined();
      expect(certificate.status, "Synthetic certificate generation (output withheld)").toBe(0);
      const cert = readFileSync(certPath),
        key = readFileSync(keyPath);
      const authentications: Array<{ secure: boolean; token: string }> = [];
      const messages: string[] = [];
      const errors: string[] = [];
      sink = new SMTPServer({
        secure: false,
        key,
        cert,
        authMethods: ["XOAUTH2"],
        onAuth(auth, session, done) {
          if (
            auth.username !== environment.EMAIL_SENDER_ADDRESS ||
            !auth.accessToken?.startsWith("local-token-")
          ) {
            done(new Error("Unexpected synthetic authentication"));
            return;
          }
          authentications.push({ secure: session.secure, token: auth.accessToken });
          done(null, { user: auth.username });
        },
        onData(stream, session, done) {
          let mime = "";
          stream.on("data", (chunk: Buffer) => {
            mime += chunk.toString();
          });
          stream.on("end", () => {
            if (
              !session.secure ||
              session.envelope.rcptTo.some(
                (recipient) => !recipient.address.endsWith("@example.test")
              )
            ) {
              done(new Error("Synthetic TLS/recipient boundary failed"));
              return;
            }
            messages.push(mime);
            done();
          });
        },
      });
      sink.on("error", (error) => {
        errors.push(error.message);
      });
      await new Promise<void>((resolve) => sink!.listen(0, "127.0.0.1", resolve));
      const address = sink.server.address();
      if (!address || typeof address === "string") throw new Error("Missing local SMTP listener");
      const acquire = vi.fn(async () => ({
        accessToken: `local-token-${acquire.mock.calls.length}`,
        expiresOn: new Date(Date.now() + 150000),
      }));
      const config = readEmailConfig(environment);
      const token = createMsalTokenProvider(config, () => ({
        acquireTokenByClientCredential: acquire,
      }));
      let factories = 0;
      service = createSmtpService(config, {
        token,
        transportFactory(options) {
          factories++;
          expect(options.pool).toBe(true);
          expect(options.requireTLS).toBe(true);
          expect(options.tls).toMatchObject({ rejectUnauthorized: true, minVersion: "TLSv1.2" });
          return nodemailer.createTransport({
            ...options,
            host: "127.0.0.1",
            port: address.port,
            maxMessages: 1,
            tls: { ...options.tls, ca: cert },
          });
        },
      });
      const send = (id: number) =>
        service!.send({
          to: "recipient@example.test",
          messageId: `<trusted-${id}@example.test>`,
          subject: "Synthetic verified STARTTLS",
          html: "<p>Fictional work only.</p>",
          text: "Fictional work only.",
          logo: null,
        });
      expect(await send(1)).toEqual({ state: "accepted" });
      advance = 90000;
      expect(await send(2)).toEqual({ state: "accepted" });
      expect(factories).toBe(1);
      expect(acquire).toHaveBeenCalledTimes(2);
      expect(acquire).toHaveBeenNthCalledWith(1, {
        scopes: ["https://outlook.office365.com/.default"],
      });
      expect(acquire).toHaveBeenNthCalledWith(2, {
        scopes: ["https://outlook.office365.com/.default"],
      });
      expect(authentications).toEqual([
        { secure: true, token: "local-token-1" },
        { secure: true, token: "local-token-2" },
      ]);
      expect(messages).toHaveLength(2);
      expect(messages[0]).toContain("Message-ID: <trusted-1@example.test>");
      expect(messages[1]).toContain("Message-ID: <trusted-2@example.test>");
      expect(
        messages.every((message) => /Content-Type:\s*multipart\/alternative/i.test(message))
      ).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      service?.close();
      if (sink?.server.listening)
        await new Promise<void>((resolve) => sink!.close(() => resolve()));
      clock.mockRestore();
      rmSync(directory, { recursive: true, force: true });
    }
  }, 20000);
});
