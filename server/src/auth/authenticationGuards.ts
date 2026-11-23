import type { RequestHandler, Response } from "express";
export type AuthenticationLimits = {
  accountAttempts?: number;
  ipAttempts?: number;
  maxConcurrent?: number;
  maxKeys?: number;
  windowMs?: number;
  now?: () => number;
};
type Counter = { attempts: number; resetsAt: number };

/** Per-process budgets. Trust forwarded addresses only via Express's explicit
 * trust-proxy policy. Bounded, fail-closed counters avoid a second allocation DoS.
 */
export function createAuthenticationGuards(options: AuthenticationLimits = {}) {
  const windowMs = options.windowMs ?? 15 * 60 * 1000;
  const now = options.now ?? Date.now;
  const counters = new Map<string, Counter>();
  let concurrent = 0;
  const refuse = (res: Response, waitMs = windowMs) => {
    res.set("Retry-After", String(Math.max(1, Math.ceil(waitMs / 1000))));
    res.status(429).json({ error: "Too many sign-in attempts. Please try again later." });
  };
  const budget = (key: string, limit: number, res: Response) => {
    const time = now();
    for (const [id, entry] of counters) if (entry.resetsAt <= time) counters.delete(id);
    const current = counters.get(key);
    if (!current && counters.size >= (options.maxKeys ?? 5000)) {
      refuse(res);
      return false;
    }
    const entry = current ?? { attempts: 0, resetsAt: time + windowMs };
    if (entry.attempts >= limit) {
      refuse(res, entry.resetsAt - time);
      return false;
    }
    entry.attempts++;
    counters.set(key, entry);
    return true;
  };
  const ip: RequestHandler = (req, res, next) => {
    if (
      budget(
        `ip:${req.ip ?? req.socket.remoteAddress ?? "unknown"}`,
        options.ipAttempts ?? 100,
        res
      )
    )
      next();
  };
  const account: RequestHandler = (req, res, next) => {
    if (
      budget(
        `account:${String(req.body.username).trim().toLowerCase()}`,
        options.accountAttempts ?? 20,
        res
      )
    )
      next();
  };
  const wrap =
    (authenticate: RequestHandler): RequestHandler =>
    (req, res, next) => {
      if (concurrent >= (options.maxConcurrent ?? 8)) {
        refuse(res, 1000);
        return;
      }
      concurrent++;
      let released = false;
      const release = () => {
        if (!released) {
          released = true;
          concurrent--;
          res.removeListener("finish", release);
        }
      };
      // A disconnect does not free capacity while the directory is still working.
      // The LDAP adapter must call next on every completed outcome, including 401.
      res.once("finish", release);
      try {
        const result = authenticate(req, res, (error) => {
          release();
          next(error);
        });
        if (result instanceof Promise) return result.finally(release);
      } catch (error) {
        release();
        next(error);
      }
    };
  return { ip, account, wrap };
}
