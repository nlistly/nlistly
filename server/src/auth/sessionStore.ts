import session from "express-session";

export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
type SessionOptions = {
  ttlMs?: number;
  maxEntries?: number;
  maxBytes?: number;
  cleanupIntervalMs?: number;
  now?: () => number;
};
type Stored = { json: string; expiresAt: number; bytes: number };
type ExpiringSession = session.SessionData & { nlistlyExpiresAt?: number };

/** Process-local sessions expire absolutely; restart signs everyone out. Replicas need a shared store with the same expiry. */
export class BoundedSessionStore extends session.Store {
  private readonly records = new Map<string, Stored>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private readonly now: () => number;
  private readonly timer: ReturnType<typeof setInterval>;
  private bytes = 0;
  constructor(options: SessionOptions = {}) {
    super();
    this.ttlMs = options.ttlMs ?? SESSION_TTL_MS;
    this.maxEntries = options.maxEntries ?? 10_000;
    this.maxBytes = options.maxBytes ?? 32 * 1024 * 1024;
    this.now = options.now ?? Date.now;
    this.timer = setInterval(() => this.prune(), options.cleanupIntervalMs ?? 60_000);
    this.timer.unref();
  }
  get size(): number {
    return this.records.size;
  }
  private remove(id: string): void {
    const old = this.records.get(id);
    if (old) {
      this.bytes -= old.bytes;
      this.records.delete(id);
    }
  }
  private prune(): void {
    const now = this.now();
    for (const [id, value] of this.records) if (value.expiresAt <= now) this.remove(id);
  }
  get(id: string, callback: (error: unknown, value?: session.SessionData | null) => void): void {
    const value = this.records.get(id);
    if (!value || value.expiresAt <= this.now()) {
      this.remove(id);
      callback(null);
      return;
    }
    callback(null, JSON.parse(value.json) as session.SessionData);
  }
  set(id: string, value: session.SessionData, callback?: (error?: unknown) => void): void {
    const now = this.now();
    const data = value as ExpiringSession;
    const cookieExpiry = data.cookie.expires
      ? new Date(String(data.cookie.expires)).getTime()
      : Infinity;
    const expiresAt = Math.min(
      this.records.get(id)?.expiresAt ?? Infinity,
      data.nlistlyExpiresAt ?? Infinity,
      now + this.ttlMs,
      Number.isFinite(cookieExpiry) ? cookieExpiry : Infinity
    );
    if (expiresAt <= now) {
      this.remove(id);
      callback?.();
      return;
    }
    const json = JSON.stringify({ ...data, nlistlyExpiresAt: expiresAt });
    const bytes = Buffer.byteLength(json);
    if (bytes > Math.min(this.maxBytes, 256 * 1024)) {
      callback?.(new Error("Session exceeds its storage limit"));
      return;
    }
    this.prune();
    this.remove(id);
    while (this.records.size >= this.maxEntries || this.bytes + bytes > this.maxBytes) {
      const oldest = this.records.keys().next().value;
      if (oldest === undefined) break;
      this.remove(oldest);
    }
    this.records.set(id, { json, expiresAt, bytes });
    this.bytes += bytes;
    callback?.();
  }
  // Activity cannot extend the initial absolute deadline.
  touch(id: string, _value: session.SessionData, callback?: () => void): void {
    this.prune();
    callback?.();
  }
  destroy(id: string, callback?: (error?: unknown) => void): void {
    this.remove(id);
    callback?.();
  }
  length(callback: (error: unknown, count?: number) => void): void {
    this.prune();
    callback(null, this.records.size);
  }
  clear(callback?: (error?: unknown) => void): void {
    this.records.clear();
    this.bytes = 0;
    callback?.();
  }
  close(): void {
    clearInterval(this.timer);
    this.clear();
  }
}
