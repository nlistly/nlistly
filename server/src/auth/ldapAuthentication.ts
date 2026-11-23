import passport from "passport";
import LdapAuth from "ldapauth-fork";
import type { Request, RequestHandler } from "express";
import type { Client } from "ldapjs";
import type { LdapProfile } from "./authorization.js";

export const LDAP_AUTHENTICATION_DEADLINE_MS = 15_000;
export const LDAP_PROFILE_ATTRIBUTES = [
  "uid",
  "sAMAccountName",
  "cn",
  "displayName",
  "givenName",
  "sn",
  "mail",
  "memberOf",
  "groups",
  "groupMembership",
  "groupMemberships",
  "isMemberOf",
] as const;
type Cancel = (done: () => void) => void;
type Attempt = { settled: boolean; expiresAt: number; cancellations: Set<Cancel> };
const attempts = new WeakMap<Request, Attempt>();
type Verify = (
  profile: LdapProfile,
  done: (error: Error | null, user?: LdapProfile | false) => void
) => void;
type Options = { server: LdapAuth.Options; usernameField: string; passwordField: string };

function destroyClient(client: Client, done: () => void): void {
  const internal = client as Client & { _socket: unknown; connectTimer?: NodeJS.Timeout | null };
  // ldapjs exposes the socket only after connection. Keep the slot until it can be closed.
  if (!internal._socket && internal.connectTimer) {
    const stopped = () => {
      client.removeListener("connect", connected);
      client.removeListener("connectError", stopped);
      done();
    };
    const connected = () => {
      client.destroy();
      stopped();
    };
    client.once("connect", connected);
    client.once("connectError", stopped);
    client.destroy();
  } else {
    client.destroy();
    done();
  }
}

export class CancellableLdapStrategy extends passport.Strategy {
  name = "ldapauth";
  constructor(
    readonly options: Options,
    private readonly verify: Verify
  ) {
    super();
  }

  authenticate(request: Request): void {
    const attempt = attempts.get(request);
    if (!attempt || attempt.settled) {
      this.error(new Error("LDAP authentication attempt is not active"));
      return;
    }
    const directory = new LdapAuth({
      ...this.options.server,
      connectTimeout: Math.min(
        this.options.server.connectTimeout ?? 5_000,
        Math.max(1, attempt.expiresAt - Date.now())
      ),
    }) as LdapAuth & { _adminClient: Client; _userClient: Client };
    let cancelling = false;
    let cancelled = false;
    const callbacks: Array<() => void> = [];
    const cancel: Cancel = (done) => {
      if (cancelled) {
        done();
        return;
      }
      callbacks.push(done);
      if (cancelling) return;
      cancelling = true;
      let pending = 2;
      const stopped = () => {
        if (--pending !== 0) return;
        cancelled = true;
        attempt.cancellations.delete(cancel);
        for (const callback of callbacks) callback();
      };
      destroyClient(directory._adminClient, stopped);
      destroyClient(directory._userClient, stopped);
    };
    attempt.cancellations.add(cancel);
    const complete = (error: Error | string | null, user?: LdapProfile) => {
      if (cancelling || attempt.settled) return;
      cancel(() => {
        if (attempt.settled) return;

        if (error) {
          if (
            (typeof error === "string" && /no such user/i.test(error)) ||
            (typeof error !== "string" &&
              ["InvalidCredentialsError", "NoSuchObjectError", "ConstraintViolationError"].includes(
                error.name
              ))
          ) {
            this.fail(undefined, 401);
          } else this.error(typeof error === "string" ? new Error(error) : error);
          return;
        }
        if (!user) {
          this.fail(undefined, 401);
          return;
        }
        // LDAP descriptors are case-insensitive; the wire library may lowercase them.
        const attributes = new Map(
          Object.entries(user).map(([name, value]) => [name.toLowerCase(), value])
        );
        const profile = Object.fromEntries(
          LDAP_PROFILE_ATTRIBUTES.flatMap((name) => {
            const value = attributes.get(name.toLowerCase());
            return value === undefined ? [] : [[name, value]];
          })
        );
        this.verify(profile, (verifyError, verified) => {
          if (attempt.settled) return;
          if (verifyError) this.error(verifyError);
          else if (!verified) this.fail(undefined, 401);
          else this.success(verified);
        });
      });
    };
    directory.on("error", (error: Error) => complete(error));
    directory.authenticate(
      request.body[this.options.usernameField],
      request.body[this.options.passwordField],
      complete
    );
  }
}

/** One wall-clock deadline spans primary AND administrator directory work.
 * Never release the caller's concurrency slot until actual work is destroyed.
 */
export function createLdapAuthenticate(
  auth: Pick<typeof passport, "authenticate">,
  options: { establishSession?: boolean } = {}
): RequestHandler {
  return (request, response, next) => {
    const attempt: Attempt = {
      settled: false,
      expiresAt: Date.now() + LDAP_AUTHENTICATION_DEADLINE_MS,
      cancellations: new Set(),
    };
    attempts.set(request, attempt);
    const finish = (error?: unknown) => {
      if (attempt.settled) return;
      attempt.settled = true;
      clearTimeout(deadline);
      response.removeListener("close", disconnect);
      attempts.delete(request);
      const cancellations = [...attempt.cancellations];
      let pending = cancellations.length;
      if (pending === 0) next(error);
      else
        for (const cancel of cancellations)
          cancel(() => {
            if (--pending === 0) next(error);
          });
    };
    const expire = () => {
      const error = new Error("LDAP authentication deadline exceeded");
      error.name = "TimeoutError";
      finish(error);
    };
    const deadline = setTimeout(expire, LDAP_AUTHENTICATION_DEADLINE_MS);
    const active = () => {
      if (attempt.settled) return false;
      if (Date.now() >= attempt.expiresAt) {
        expire();
        return false;
      }
      return true;
    };
    const disconnect = () => {
      const error = new Error("LDAP authentication client disconnected");
      error.name = "AbortError";
      finish(error);
    };
    response.once("close", disconnect);
    try {
      auth.authenticate("ldapauth", (error: Error | null, user: LdapProfile | false) => {
        if (!active()) return;
        if (error) {
          finish(error);
          return;
        }
        if (!user) {
          finish({ code: 49 });
          return;
        }
        auth.authenticate(
          "ldapadmin",
          (adminError: Error | null, adminUser: LdapProfile | false) => {
            if (!active()) return;
            if (adminError) {
              finish(adminError);
              return;
            }
            if (adminUser) user.adminByGroupSearch = true;
            // Installation diagnostics verify identity without granting app access.
            if (options.establishSession === false) {
              request.user = user;
              finish();
              return;
            }
            request.logIn(user, (loginError) => {
              if (active()) finish(loginError);
            });
          }
        )(request, response, finish);
      })(request, response, finish);
    } catch (error) {
      finish(error);
    }
  };
}
