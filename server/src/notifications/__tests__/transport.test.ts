import { describe, it, expect, vi } from "vitest";
import { readEmailConfig, createSmtpService, createMsalTokenProvider } from "../transport.js";
import { defaultEvent, defaultTemplate } from "../settings.js";
import { renderEmail } from "../templates.js";
import nodemailer, { type SMTPPoolOptions } from "nodemailer";
import { SMTPServer } from "smtp-server";
const env = {
  EMAIL_MODE: "live",
  EMAIL_TENANT_ID: "11111111-1111-4111-8111-111111111111",
  EMAIL_CLIENT_ID: "22222222-2222-4222-8222-222222222222",
  EMAIL_CREDENTIAL_SOURCE: "client_secret",
  EMAIL_CLIENT_SECRET: "fictional-secret",
  EMAIL_SMTP_HOST: "smtp.example.test",
  EMAIL_SMTP_PORT: "587",
  EMAIL_SENDER_ADDRESS: "sender@example.test",
  EMAIL_SENDER_NAME: "Nlistly",
  EMAIL_APP_URL: "https://nlistly.example",
};
describe("environment-only SMTP OAuth", () => {
  it("does not construct a transport or OAuth client in disabled/preview mode", async () => {
    const make = vi.fn();
    const token = vi.fn();
    expect(readEmailConfig({}).mode).toBe("disabled");
    const service = createSmtpService(readEmailConfig({ EMAIL_MODE: "preview" }), {
      transportFactory: make,
      token,
    });
    expect(
      await service.send({
        to: "fictional@example.test",
        messageId: "<fixture@example.test>",
        subject: "Preview",
        html: "<p>Preview</p>",
        text: "Preview",
        logo: null,
      })
    ).toEqual({ state: "preview" });
    expect(make).not.toHaveBeenCalled();
    expect(token).not.toHaveBeenCalled();

    expect(() => readEmailConfig({ ...env, EMAIL_SENDER_NAME: "x\r\nBcc:y" })).toThrow(/header/i);
  });
  it("uses the SMTP .default resource via supported client-credential acquisition and never Graph", async () => {
    const acquire = vi
      .fn()
      .mockResolvedValue({ accessToken: "local-token", expiresOn: new Date(Date.now() + 600000) });
    const token = createMsalTokenProvider(readEmailConfig(env), () => ({
      acquireTokenByClientCredential: acquire,
    }));
    expect(await token()).toBe("local-token");
    expect(await token()).toBe("local-token");
    expect(acquire).toHaveBeenCalledWith({ scopes: ["https://outlook.office365.com/.default"] });
  });
  it("refreshes near-expiry tokens through MSAL and coalesces concurrent acquisitions", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-11-01Z"));
      const acquire = vi.fn(async () => ({
        accessToken: `local-token-${acquire.mock.calls.length}`,
        expiresOn: new Date(Date.now() + 300000),
      }));
      const factory = vi.fn(() => ({ acquireTokenByClientCredential: acquire }));
      const token = createMsalTokenProvider(readEmailConfig(env), factory);
      expect(factory).not.toHaveBeenCalled();
      await Promise.all([token(), token(), token()]);
      expect(acquire).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(181000);
      expect(await token()).toBe("local-token-2");
      expect(acquire).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
  it("treats unacknowledged socket loss as ambiguous even when Nodemailer labels the command CONN", async () => {
    const { SendFailure } = await import("../transport.js");
    const message = {
      to: "recipient@example.test",
      messageId: "<fixture@example.test>",
      subject: "Work",
      html: "<p>Work</p>",
      text: "Work",
      logo: null,
    };
    for (const [error, state] of [
      [{ command: "CONN", code: "ESOCKET", message: "fixture secret" }, "ambiguous"],
      [{ command: "DATA", responseCode: 451 }, "retry"],
      [{ command: "DATA", responseCode: 550 }, "failed"],
      [{ command: "AUTH", code: "EAUTH" }, "retry"],
    ] as const) {
      const service = createSmtpService(readEmailConfig(env), {
        token: async () => "fixture-token",
        transportFactory: () => ({
          sendMail: async () => {
            throw error;
          },
          close() {},
        }),
      });
      try {
        await service.send(message);
        throw new Error("Expected failure");
      } catch (failure) {
        expect(failure).toBeInstanceOf(SendFailure);
        expect((failure as InstanceType<typeof SendFailure>).state).toBe(state);
        expect(String(failure)).not.toContain("fixture secret");
      } finally {
        service.close();
      }
    }
  });
  it("fails closed against a loopback server with an untrusted TLS certificate", async () => {
    let received = false;
    const sink = new SMTPServer({
      secure: true,
      authOptional: true,
      onData(stream, _session, done) {
        received = true;
        stream.resume();
        stream.on("end", () => done());
      },
    });
    sink.on("error", () => {});
    await new Promise<void>((resolve) => sink.listen(0, "127.0.0.1", resolve));
    const address = sink.server.address();
    if (!address || typeof address === "string") throw new Error("No local TLS sink");
    const service = createSmtpService(readEmailConfig({ ...env, EMAIL_SMTP_PORT: "465" }), {
      token: async () => "fixture-token",
      transportFactory: (options) =>
        nodemailer.createTransport({
          ...options,
          host: "127.0.0.1",
          port: address.port,
          pool: false,
        }),
    });
    try {
      await expect(
        service.send({
          to: "recipient@example.test",
          messageId: "<tls@example.test>",
          subject: "TLS fixture",
          html: "<p>Fixture</p>",
          text: "Fixture",
          logo: null,
        })
      ).rejects.toMatchObject({ state: "ambiguous", reason: "smtp_outcome_unknown" });
      expect(received).toBe(false);
    } finally {
      service.close();
      await new Promise<void>((resolve) => sink.close(() => resolve()));
    }
  });
  it("sends MIME/inline CID through a loopback-only injected SMTP/token fixture with production TLS safeguards", async () => {
    let mime = "";
    let authToken = "";
    const sink = new SMTPServer({
      secure: false,
      hideSTARTTLS: true,
      authMethods: ["XOAUTH2"],
      onAuth(auth, _session, done) {
        authToken = auth.accessToken ?? "";
        done(null, { user: auth.username });
      },
      onData(stream, _session, done) {
        stream.on("data", (chunk) => {
          mime += chunk.toString();
        });
        stream.on("end", () => done());
      },
    });
    await new Promise<void>((resolve) => sink.listen(0, "127.0.0.1", resolve));
    const address = sink.server.address();
    if (!address || typeof address === "string") throw new Error("No local sink");
    const cfg = readEmailConfig(env);
    let captured: SMTPPoolOptions | undefined;
    const service = createSmtpService(cfg, {
      token: async () => "fixture-token",
      transportFactory(options) {
        captured = options;
        return nodemailer.createTransport({
          ...options,
          host: "127.0.0.1",
          port: address.port,
          secure: false,
          requireTLS: false,
          ignoreTLS: true,
          pool: false,
        });
      },
    });
    try {
      const template = defaultTemplate();
      template.logo = {
        mime: "image/png",
        alt: "Brand",
        base64:
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j0ioAAAAASUVORK5CYII=",
      };
      const message = renderEmail(defaultEvent("panel_assigned"), template, {
        recipientName: "Sam",
        eventName: "Panel",
        items: [],
        appUrl: env.EMAIL_APP_URL,
      });
      expect(
        await service.send({
          ...message,
          to: "recipient@example.test",
          messageId: "<fixture@example.test>",
        })
      ).toEqual({ state: "accepted" });
      const auth = captured?.auth;
      const expires =
        auth && typeof auth === "object" && "expires" in auth ? auth.expires : undefined;
      expect(expires).toBeGreaterThan(Date.now());
      expect(expires).toBeLessThanOrEqual(Date.now() + 60000);
      expect(captured?.pool).toBe(true);
      expect(captured?.maxConnections).toBe(1);
      expect(captured?.maxMessages).toBe(Infinity);
      expect(captured?.rateLimit).toBe(30);
      expect(captured?.rateDelta).toBe(60000);
      expect(captured?.socketTimeout).toBe(cfg.socketTimeout + 60000);
      expect(captured?.tls).toMatchObject({ rejectUnauthorized: true, minVersion: "TLSv1.2" });
      expect(captured?.requireTLS).toBe(true);
      expect(captured?.disableFileAccess).toBe(true);
      expect(captured?.disableUrlAccess).toBe(true);
      expect(authToken).toBe("fixture-token");
      expect(mime).toContain("multipart/alternative");
      expect(mime).toContain("Content-ID: <nlistly-logo>");
      expect(mime).toContain("text/plain");
    } finally {
      service.close();
      await new Promise<void>((resolve) => sink.close(() => resolve()));
    }
  });
});
