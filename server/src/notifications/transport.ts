import nodemailer, { type SMTPPoolOptions, type SendMailOptions } from "nodemailer";
import { ConfidentialClientApplication, type Configuration } from "@azure/msal-node";
import type { EmailMode } from "@nlistly/shared";
import { safeHeader } from "./templates.js";
export interface EmailConfig {
  mode: EmailMode;
  appUrl: string;
  tenantId?: string;
  clientId?: string;
  credentialSource?: "client_secret" | "certificate";
  clientSecret?: string;
  certificate?: { thumbprintSha256: string; privateKey: string };
  host?: string;
  port?: number;
  secure?: boolean;
  senderAddress?: string;
  senderName?: string;
  connectionTimeout: number;
  greetingTimeout: number;
  socketTimeout: number;
}
export function validMailbox(value: string): boolean {
  return (
    typeof value === "string" &&
    value.length <= 254 &&
    /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,63}$/.test(
      value
    )
  );
}
/** Never loads dotenv. Call with the server's already-loaded environment. */
export function readEmailConfig(env: Record<string, string | undefined>): EmailConfig {
  const mode = env.EMAIL_MODE ?? "disabled";
  if (!["disabled", "preview", "live"].includes(mode)) throw new Error("Invalid EMAIL_MODE");
  const config: EmailConfig = {
    mode: mode as EmailMode,
    appUrl: env.EMAIL_APP_URL ?? "https://nlistly.example",
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 30000,
  };
  if (mode !== "live") return config;
  function required(key: string) {
    const value = env[key];
    if (!value) throw new Error(`Missing ${key}`);
    return value;
  }
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  config.tenantId = required("EMAIL_TENANT_ID");
  config.clientId = required("EMAIL_CLIENT_ID");
  if (!uuid.test(config.tenantId) || !uuid.test(config.clientId))
    throw new Error("Invalid Microsoft application identity");
  const source = required("EMAIL_CREDENTIAL_SOURCE");
  if (source === "client_secret") {
    config.credentialSource = source;
    config.clientSecret = required("EMAIL_CLIENT_SECRET");
  } else if (source === "certificate") {
    config.credentialSource = source;
    config.certificate = {
      thumbprintSha256: required("EMAIL_CERTIFICATE_SHA256"),
      privateKey: required("EMAIL_CERTIFICATE_PRIVATE_KEY"),
    };
    if (
      !/^[A-Fa-f0-9]{64}$/.test(config.certificate.thumbprintSha256) ||
      !config.certificate.privateKey.includes("PRIVATE KEY")
    )
      throw new Error("Invalid certificate credential");
  } else throw new Error("Invalid EMAIL_CREDENTIAL_SOURCE");
  config.host = required("EMAIL_SMTP_HOST");
  if (!/^[a-zA-Z0-9.-]+$/.test(config.host)) throw new Error("Invalid SMTP host");
  config.port = Number(env.EMAIL_SMTP_PORT ?? "587");
  if (![465, 587].includes(config.port))
    throw new Error("SMTP requires port 465 or 587 with verified TLS");
  config.secure = config.port === 465;
  config.senderAddress = required("EMAIL_SENDER_ADDRESS");
  if (!validMailbox(config.senderAddress)) throw new Error("Invalid sender mailbox");
  config.senderName = safeHeader(env.EMAIL_SENDER_NAME ?? "Nlistly");
  config.appUrl = required("EMAIL_APP_URL");
  const url = new URL(config.appUrl);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.hash ||
    url.search ||
    url.pathname !== "/"
  )
    throw new Error("Invalid EMAIL_APP_URL");
  for (const [key, setting] of [
    ["EMAIL_CONNECTION_TIMEOUT_MS", "connectionTimeout"],
    ["EMAIL_GREETING_TIMEOUT_MS", "greetingTimeout"],
    ["EMAIL_SOCKET_TIMEOUT_MS", "socketTimeout"],
  ] as const) {
    const n = Number(env[key] ?? config[setting]);
    if (!Number.isInteger(n) || n < 1000 || n > 120000) throw new Error(`Invalid ${key}`);
    config[setting] = n;
  }
  return config;
}
export type TokenProvider = () => Promise<string>;
interface MsalClient {
  acquireTokenByClientCredential(request: {
    scopes: string[];
  }): Promise<{ accessToken: string; expiresOn?: Date | null } | null>;
}
export function createMsalTokenProvider(
  config: EmailConfig,
  factory: (config: Configuration) => MsalClient = (options) =>
    new ConfidentialClientApplication(options)
): TokenProvider {
  let client: MsalClient | undefined;
  let cached: { token: string; expires: number } | undefined;
  let pending: Promise<string> | undefined;
  return async () => {
    if (config.mode !== "live") throw new Error("OAuth unavailable outside live mode");
    if (cached && cached.expires > Date.now() + 120000) return cached.token;
    if (pending) return pending;
    pending = (async () => {
      client ??= factory({
        auth: {
          authority: `https://login.microsoftonline.com/${config.tenantId}`,
          clientId: config.clientId!,
          ...(config.credentialSource === "certificate"
            ? { clientCertificate: config.certificate! }
            : { clientSecret: config.clientSecret! }),
        },
        system: { loggerOptions: { piiLoggingEnabled: false, loggerCallback: () => {} } },
      });
      const result = await client.acquireTokenByClientCredential({
        scopes: ["https://outlook.office365.com/.default"],
      });
      if (!result?.accessToken || !result.expiresOn || +result.expiresOn <= Date.now() + 30000)
        throw new Error("OAuth token unavailable");
      cached = { token: result.accessToken, expires: +result.expiresOn };
      return result.accessToken;
    })();
    try {
      return await pending;
    } finally {
      pending = undefined;
    }
  };
}
export class SendFailure extends Error {
  constructor(
    public readonly state: "retry" | "failed" | "ambiguous",
    public readonly reason: string
  ) {
    super(reason);
  }
}
export interface SmtpMessage {
  to: string;
  messageId: string;
  subject: string;
  html: string;
  text: string;
  logo: Buffer | null;
  logoMime?: string;
}
export interface EmailTransport {
  send(message: SmtpMessage): Promise<{ state: "accepted" | "preview" }>;
  close(): void;
}
interface Transport {
  sendMail(message: SendMailOptions): Promise<{ accepted?: unknown[]; rejected?: unknown[] }>;
  close(): void;
  set?(key: string, callback: unknown): void;
}
export interface TransportDependencies {
  token?: TokenProvider;
  transportFactory?: (options: SMTPPoolOptions) => Transport;
}
export function createSmtpService(
  config: EmailConfig,
  deps: TransportDependencies = {}
): EmailTransport {
  let transport: Transport | undefined;
  const token = deps.token ?? createMsalTokenProvider(config);
  return {
    async send(message) {
      if (config.mode === "disabled") throw new SendFailure("failed", "delivery_disabled");
      if (config.mode === "preview") return { state: "preview" };
      if (!validMailbox(message.to)) throw new SendFailure("failed", "invalid_recipient");
      safeHeader(message.subject);
      safeHeader(message.messageId);
      let accessToken: string;
      try {
        accessToken = await token();
      } catch {
        throw new SendFailure("retry", "oauth_unavailable");
      }
      // Serial claims fit the process-local rate window inside the lease. Reuse the connection and allow rate-window waits in its timeout.
      transport ??= (deps.transportFactory ?? ((options) => nodemailer.createTransport(options)))({
        host: config.host!,
        port: config.port!,
        secure: config.secure!,
        requireTLS: true,
        pool: true,
        maxConnections: 1,
        maxMessages: Infinity,
        rateLimit: 30,
        rateDelta: 60000,
        connectionTimeout: config.connectionTimeout,
        greetingTimeout: config.greetingTimeout,
        socketTimeout: config.socketTimeout + 60000,
        tls: { rejectUnauthorized: true, minVersion: "TLSv1.2" },
        auth: {
          type: "OAuth2",
          user: config.senderAddress!,
          accessToken,
          expires: Date.now() + 60000,
        },
        disableFileAccess: true,
        disableUrlAccess: true,
        logger: false,
        debug: false,
      });
      transport.set?.(
        "oauth2_provision_cb",
        (
          _user: string,
          _renew: boolean,
          callback: (error: Error | null, token?: string, expires?: number) => void
        ) => {
          token().then(
            (value) => callback(null, value, Date.now() + 60000),
            () => callback(new Error("OAuth token unavailable"))
          );
        }
      );
      try {
        const result = await transport.sendMail({
          from: { name: config.senderName!, address: config.senderAddress! },
          to: message.to,
          envelope: { from: config.senderAddress!, to: [message.to] },
          subject: message.subject,
          messageId: message.messageId,
          html: message.html,
          text: message.text,
          disableFileAccess: true,
          disableUrlAccess: true,
          attachments: message.logo
            ? [
                {
                  filename: message.logoMime === "image/jpeg" ? "logo.jpg" : "logo.png",
                  content: message.logo,
                  contentType: message.logoMime ?? "image/png",
                  cid: "nlistly-logo",
                  contentDisposition: "inline",
                },
              ]
            : [],
        });
        if (!result.accepted?.length || result.rejected?.length)
          throw new SendFailure("failed", "smtp_rejected");
        return { state: "accepted" };
      } catch (error) {
        if (error instanceof SendFailure) throw error;
        const e = error as { responseCode?: number; command?: string; code?: string };
        if (e.responseCode && e.responseCode >= 400 && e.responseCode < 500)
          throw new SendFailure("retry", "smtp_transient_rejection");
        if (e.responseCode && e.responseCode >= 500)
          throw new SendFailure("failed", "smtp_permanent_rejection");
        if (
          ["AUTH", "EHLO", "STARTTLS", "MAIL FROM", "RCPT TO"].includes(e.command ?? "") ||
          ["EAUTH", "EDNS", "ETLS"].includes(e.code ?? "")
        )
          throw new SendFailure("retry", "smtp_connection_or_auth_failure");
        throw new SendFailure("ambiguous", "smtp_outcome_unknown");
      }
    },
    close() {
      transport?.close();
      transport = undefined;
    },
  };
}
