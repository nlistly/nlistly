import { createHmac, randomBytes } from "node:crypto";
import type session from "express-session";
import { SESSION_TTL_MS } from "../auth/sessionStore.js";
import { PushError } from "./errors.js";
import type { PushBinding } from "./store.js";

/** Raw session IDs remain process-local, like the session store itself, never in SQL. */
export function createPushSessions(store: Pick<session.Store, "get">, clock = () => new Date()) {
  const secret = randomBytes(32);
  const records = new Map<string, { sessionId: string; expiresAt: number }>();
  const hash = (sessionId: string) => createHmac("sha256", secret).update(sessionId).digest("hex");
  async function read(sessionId: string): Promise<session.SessionData | null> {
    return new Promise((resolve, reject) => {
      store.get(sessionId, (error, value) =>
        error
          ? reject(new PushError(503, "Session verification is unavailable."))
          : resolve(value ?? null)
      );
    });
  }
  function expiry(value: session.SessionData): number {
    const stored = value as session.SessionData & { nlistlyExpiresAt?: number };
    return Math.min(
      stored.nlistlyExpiresAt ?? Infinity,
      value.cookie.expires ? new Date(value.cookie.expires).getTime() : Infinity,
      clock().getTime() + SESSION_TTL_MS
    );
  }
  return {
    async binding(sessionId: string): Promise<PushBinding> {
      const value = await read(sessionId);
      const expiresAt = value ? expiry(value) : 0;
      if (!value || !Number.isFinite(expiresAt) || expiresAt <= clock().getTime())
        throw new PushError(401, "A current application session is required.");
      for (const [key, record] of records)
        if (record.expiresAt <= clock().getTime()) records.delete(key);
      const key = hash(sessionId);
      if (!records.has(key) && records.size >= 10000)
        throw new PushError(429, "Desktop notification session capacity has been reached.");
      records.set(key, { sessionId, expiresAt });
      return { hash: key, expiresAt: new Date(expiresAt) };
    },
    async isActive(key: string): Promise<boolean> {
      const record = records.get(key);
      if (!record || record.expiresAt <= clock().getTime()) {
        records.delete(key);
        return false;
      }
      const value = await read(record.sessionId);
      if (!value || expiry(value) <= clock().getTime()) {
        records.delete(key);
        return false;
      }
      return true;
    },
    forget(sessionId: string): string {
      const key = hash(sessionId);
      records.delete(key);
      return key;
    },
  };
}
export type PushSessions = ReturnType<typeof createPushSessions>;
