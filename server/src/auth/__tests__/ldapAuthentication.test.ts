import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import net from "node:net";
import type { ErrorRequestHandler, Request, RequestHandler, Response } from "express";
import ldap from "ldapjs";
import LdapAuth from "ldapauth-fork";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../../http/app.js";
import type { LdapProfile } from "../authorization.js";
import { CancellableLdapStrategy, createLdapAuthenticate } from "../ldapAuthentication.js";

vi.mock("dotenv", () => ({ default: { config: () => ({}) } }));
vi.mock("../../db/index.js", () => ({ db: undefined, checkDatabase: async () => false }));
const require = createRequire(import.meta.url);

type Tracker = { pending: number; fetch(id: number): { callback: (message: unknown) => void } };
type Transport = EventEmitter & {
  timeout: number;
  destroyed: boolean;
  connected: boolean;
  log: { trace(): void };
  _tracker: Tracker | null;
  _socket: Socket | null;
  _updateIdle(): void;
  queue: { freeze(): void; flush(): void };
  bind(dn: string, password: string, done: (error: Error | null) => void): void;
  unbind(done?: (error: Error | null) => void): void;
  search(
    base: string,
    options: { filter: string; scope: string; attributes: string[] },
    done: (error: Error | null, result: EventEmitter) => void
  ): void;
  destroy(): void;
};
type Socket = EventEmitter & {
  destroyed: boolean;
  write(bytes: Buffer, done: () => void): boolean;
  destroy(): void;
};
const Client = require("ldapjs/lib/client/client") as {
  prototype: {
    _sendSocket(
      this: Transport,
      message: unknown,
      expected: number[],
      emitter: EventEmitter,
      done: unknown
    ): void;
    destroy(this: Transport): void;
    _onClose(this: Transport): void;
  };
};
const trackerFactory = require("ldapjs/lib/client/message-tracker") as (options: object) => Tracker;
const { SearchRequest, SearchEntry, SearchResponse } = ldap as unknown as {
  SearchRequest: new (options: object) => { messageId: number };
  SearchEntry: new (options: object) => unknown;
  SearchResponse: new (options: object) => unknown;
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

it("can verify setup credentials without creating an ordinary Passport session", () => {
  const profile = { uid: "first-admin", authorizedByGroupSearch: true };
  const auth = {
    authenticate: (name: string, done: (error: null, user: LdapProfile | false) => void) => () =>
      done(null, name === "ldapauth" ? profile : false),
  };
  const logIn = vi.fn((_user, done: () => void) => done());
  const req = {
    body: { username: "first-admin", password: "synthetic-only" },
    logIn,
  } as unknown as Request;
  const res = new EventEmitter() as Response;
  const next = vi.fn();
  createLdapAuthenticate(auth as unknown as Parameters<typeof createLdapAuthenticate>[0], {
    establishSession: false,
  })(req, res, next);
  expect(next).toHaveBeenCalledWith(undefined);
  expect(req.user).toEqual(profile);
  expect(logIn).not.toHaveBeenCalled();
});

/** Real ldapauth-fork searches and ldapjs message timers/destroy/close; only
 * transport and successful binds are synthetic. No TCP/TLS directory exists.
 */
function fixture(
  mode:
    | "partial-primary"
    | "partial-admin"
    | "silent-primary"
    | "success"
    | "user-only"
    | "no-user"
    | "invalid-password"
    | "admin-unavailable"
    | "connecting-user"
) {
  vi.useFakeTimers();
  for (const [key, value] of Object.entries({
    LDAP_URL: "ldap://synthetic.invalid:389",
    LDAP_BASE_DN: "dc=synthetic,dc=invalid",
    LDAP_AUTHORIZED_GROUP: "users",
    LDAP_SEARCH_FILTER: "(uid={{username}})",
  }))
    vi.stubEnv(key, value);
  vi.stubEnv("LDAP_BIND_DN", undefined);
  vi.stubEnv("LDAP_BIND_CREDENTIALS", undefined);
  const clients: Array<{ client: Transport; socket: Socket; tracker: Tracker }> = [];
  const searches: Array<{ admin: boolean; handle: (message: unknown) => void; id: number }> = [];
  const connectingSockets: Array<net.Socket> = [];
  const realCreateClient = ldap.createClient;
  vi.spyOn(net, "connect").mockImplementation((() => {
    const socket = new EventEmitter() as net.Socket;
    Object.assign(socket, {
      readable: true,
      writable: true,
      destroyed: false,
      setKeepAlive() {},
      end() {},
      write(_bytes: Buffer, done: () => void) {
        done();
        return true;
      },
    });
    socket.destroy = () => {
      Object.assign(socket, { destroyed: true });
      socket.emit("close");
      return socket;
    };
    connectingSockets.push(socket);
    return socket;
  }) as typeof net.connect);
  let clientCount = 0;
  const searchedRequests = new WeakSet<Request>();
  let adminSearch = false;
  const originalStrategyAuthenticate = CancellableLdapStrategy.prototype.authenticate;
  vi.spyOn(CancellableLdapStrategy.prototype, "authenticate").mockImplementation(function (
    this: CancellableLdapStrategy,
    request
  ) {
    adminSearch = searchedRequests.has(request);
    searchedRequests.add(request);
    originalStrategyAuthenticate.call(this, request);
  });
  const completions: Array<(error: Error | string | null, user?: LdapProfile) => void> = [];
  const originalAuthenticate = LdapAuth.prototype.authenticate;
  vi.spyOn(LdapAuth.prototype, "authenticate").mockImplementation(function (
    this: LdapAuth,
    username,
    password,
    done
  ) {
    completions.push(done as (error: Error | string | null, user?: LdapProfile) => void);
    originalAuthenticate.call(this, username, password, done);
  });
  vi.spyOn(ldap, "createClient").mockImplementation((options) => {
    if (mode === "connecting-user" && ++clientCount % 2 === 0) return realCreateClient(options);
    const client = new EventEmitter() as Transport;
    client.timeout = options!.timeout!;
    client.destroyed = false;
    client.connected = true;
    client.log = { trace() {} };
    const tracker = (client._tracker = trackerFactory({ id: "synthetic", parser: {} }));
    client._updateIdle = () => {};
    client.queue = { freeze() {}, flush() {} };
    const socket = (client._socket = new EventEmitter() as Socket);
    socket.destroyed = false;
    socket.write = (_bytes, done) => {
      done();
      return true;
    };
    socket.destroy = () => {
      socket.destroyed = true;
      Client.prototype._onClose.call(client);
    };
    client.bind = (_dn, _password, done) =>
      done(
        mode === "invalid-password"
          ? Object.assign(new Error("SYNTHETIC_SECRET"), { name: "InvalidCredentialsError" })
          : null
      );
    client.unbind = (done) => {
      done?.(null);
    };
    client.destroy = Client.prototype.destroy;
    client.search = (_base, searchOptions, done) => {
      const message = new SearchRequest({
        baseObject: "dc=synthetic,dc=invalid",
        scope: searchOptions.scope,
        filter: ldap.parseFilter(searchOptions.filter),
        attributes: searchOptions.attributes,
      });
      Client.prototype._sendSocket.call(client, message, [0], new EventEmitter(), done);
      const { callback: handle } = tracker.fetch(message.messageId);
      const admin = adminSearch;
      searches.push({ admin, handle, id: message.messageId });
      if (mode === "silent-primary") return;
      if (admin && mode === "admin-unavailable") {
        handle(new Error("SYNTHETIC_SECRET"));
        return;
      }
      if (mode !== "no-user" && !(admin && mode === "user-only"))
        handle(
          new SearchEntry({
            messageId: message.messageId,
            objectName: "uid=synthetic,dc=synthetic,dc=invalid",
            attributes: [{ type: "uid", values: ["synthetic"] }],
          })
        );
      if (
        mode === "partial-primary" ||
        mode === "connecting-user" ||
        (mode === "partial-admin" && admin)
      )
        return;
      handle(new SearchResponse({ messageId: message.messageId, status: 0 }));
    };
    clients.push({ client, socket, tracker });
    return client as unknown as ldap.Client;
  });
  const app = createApp();
  const baselineTimers = vi.getTimerCount();
  type Layer = {
    handle: ErrorRequestHandler;
    route?: { path: string; stack: Array<{ handle: RequestHandler }> };
  };
  const stack = (app.router as unknown as { stack: Layer[] }).stack;
  const route = stack.find((layer) => layer.route?.path === "/api/auth/login")!.route!;
  const errorHandler = stack.at(-1)!.handle;
  const logger = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const authenticate = route.stack[4]!.handle;
  function attempt() {
    const firstClient = clients.length;
    let ownClients: typeof clients = [];
    const response = new EventEmitter() as Response;
    response.status = vi.fn((code) => {
      response.statusCode = code;
      return response;
    });
    response.set = vi.fn(() => response);
    response.json = vi.fn(() => {
      response.emit("finish");
      return response;
    });
    const logIn = vi.fn((_user, done: (error?: Error) => void) => done());
    const req = {
      path: "/api/auth/login",
      body: { username: "synthetic", password: "SYNTHETIC_SECRET" },
      query: {},
      logIn,
    } as unknown as Request;
    const next = vi.fn((error?: unknown) => {
      expect(ownClients.every(({ client, socket }) => client.destroyed && socket.destroyed)).toBe(
        true
      );
      if (error) errorHandler(error, req, response, () => {});
    });
    authenticate(req, response, next);
    ownClients = clients.slice(firstClient);
    return { request: req, response, next, logIn, clients: ownClients };
  }
  return { clients, searches, completions, attempt, logger, baselineTimers, connectingSockets };
}

describe("overall LDAP authentication deadline", () => {
  it("cancels eight partial primary searches before releasing capacity at the deadline", () => {
    const { attempt, clients, searches } = fixture("partial-primary");
    const pending = Array.from({ length: 8 }, () => attempt());
    expect(searches).toHaveLength(8);
    expect(attempt().response.statusCode).toBe(429);
    vi.advanceTimersByTime(15_000);
    expect(pending.every((item) => item.next.mock.calls.length === 1)).toBe(true);
    expect(pending.every((item) => item.response.statusCode === 503)).toBe(true);
    expect(pending.every((item) => item.logIn.mock.calls.length === 0)).toBe(true);
    expect(
      clients.every(
        ({ client, socket, tracker }) =>
          client.destroyed && socket.destroyed && tracker.pending === 0
      )
    ).toBe(true);
    expect(attempt().response.statusCode).not.toBe(429);
  });

  it.each(["partial-primary", "partial-admin"] as const)(
    "cancels %s work on client disconnection before releasing its slot",
    (mode) => {
      const { attempt, completions } = fixture(mode);
      const pending = Array.from({ length: 8 }, () => attempt());
      expect(attempt().response.statusCode).toBe(429);
      pending[0]!.response.emit("close");
      expect(pending[0]!.next).toHaveBeenCalledTimes(1);
      expect(
        pending[0]!.clients.every(
          ({ client, socket, tracker }) =>
            client.destroyed && socket.destroyed && tracker.pending === 0
        )
      ).toBe(true);
      for (const complete of completions.slice(0, mode === "partial-admin" ? 2 : 1))
        complete(null, { uid: "late-success" });
      expect(pending[0]!.logIn).not.toHaveBeenCalled();
      expect(pending[0]!.next).toHaveBeenCalledTimes(1);
      expect(attempt().response.statusCode).not.toBe(429);
      vi.advanceTimersByTime(60_000);
      expect(pending.every((item) => item.next.mock.calls.length === 1)).toBe(true);
    }
  );

  it("bounds partial administrator searches using the same overall deadline", () => {
    const { attempt, clients, searches, completions, logger } = fixture("partial-admin");
    const pending = Array.from({ length: 8 }, () => attempt());
    expect(searches.filter((search) => search.admin)).toHaveLength(8);
    expect(attempt().response.statusCode).toBe(429);
    vi.advanceTimersByTime(14_999);
    expect(pending.every((item) => item.next.mock.calls.length === 0)).toBe(true);
    vi.advanceTimersByTime(1);
    expect(
      pending.every((item) => item.response.statusCode === 503 && item.next.mock.calls.length === 1)
    ).toBe(true);
    expect(
      clients.every(
        ({ client, socket, tracker }) =>
          client.destroyed && socket.destroyed && tracker.pending === 0
      )
    ).toBe(true);
    for (const complete of completions) complete(null, { uid: "late-success" });
    vi.advanceTimersByTime(60_000);
    expect(
      pending.every(
        (item) => item.logIn.mock.calls.length === 0 && item.next.mock.calls.length === 1
      )
    ).toBe(true);
    expect(logger.mock.calls).toEqual(
      Array.from({ length: 8 }, () => ["Authentication service error"])
    );
    expect(attempt().response.statusCode).not.toBe(429);
  });

  it("does not restart the overall deadline when the administrator lookup begins", () => {
    const { attempt, searches, completions } = fixture("partial-primary");
    const pending = attempt();
    vi.advanceTimersByTime(14_000);
    searches[0]!.handle(new SearchResponse({ messageId: searches[0]!.id, status: 0 }));
    expect(searches).toHaveLength(2);
    expect(searches[1]!.admin).toBe(true);
    vi.advanceTimersByTime(1_000);
    expect(pending.response.statusCode).toBe(503);
    for (const complete of completions) complete(null, { uid: "late-success" });
    expect(pending.logIn).not.toHaveBeenCalled();
    expect(pending.next).toHaveBeenCalledTimes(1);
  });

  it("ignores successful callbacks and transport errors arriving after a primary deadline", () => {
    const { attempt, clients, completions } = fixture("partial-primary");
    const pending = attempt();
    vi.advanceTimersByTime(15_000);
    completions[0]!(null, { uid: "late-success" });
    for (const { client } of clients) client.emit("error", new Error("SYNTHETIC_SECRET"));
    expect(pending.response.statusCode).toBe(503);
    expect(pending.next).toHaveBeenCalledTimes(1);
    expect(pending.logIn).not.toHaveBeenCalled();
  });

  it("retains the real adapter's silent-directory timeout as an additional bound", () => {
    const { attempt, clients } = fixture("silent-primary");
    const pending = attempt();
    vi.advanceTimersByTime(10_000);
    expect(pending.response.statusCode).toBe(503);
    expect(pending.next).toHaveBeenCalledTimes(1);
    expect(
      clients.every(
        ({ client, socket, tracker }) =>
          client.destroyed && socket.destroyed && tracker.pending === 0
      )
    ).toBe(true);
    vi.advanceTimersByTime(60_000);
    expect(pending.next).toHaveBeenCalledTimes(1);
  });

  it.each(["success", "user-only"] as const)(
    "preserves group-derived authentication for %s",
    (mode) => {
      const { attempt, clients, baselineTimers } = fixture(mode);
      const pending = attempt();
      expect(pending.next).toHaveBeenCalledExactlyOnceWith(undefined);
      expect(pending.logIn).toHaveBeenCalledTimes(1);
      expect(pending.logIn.mock.calls[0]![0]).toMatchObject({
        uid: "synthetic",
        authorizedByGroupSearch: true,
        ...(mode === "success" ? { adminByGroupSearch: true } : {}),
      });
      if (mode === "user-only")
        expect((pending.logIn.mock.calls[0]![0] as LdapProfile).adminByGroupSearch).toBeUndefined();
      expect(clients.every(({ client, socket }) => client.destroyed && socket.destroyed)).toBe(
        true
      );
      expect(vi.getTimerCount()).toBe(baselineTimers);
    }
  );

  it.each(["no-user", "invalid-password"] as const)(
    "retains sanitized 401 behavior for %s",
    (mode) => {
      const { attempt, clients, logger, baselineTimers } = fixture(mode);
      const pending = attempt();
      expect(pending.response.statusCode).toBe(401);
      expect(pending.response.json).toHaveBeenCalledWith({
        error: "Incorrect username and/or password.",
      });
      expect(pending.logIn).not.toHaveBeenCalled();
      expect(logger).not.toHaveBeenCalled();
      expect(clients.every(({ client, socket }) => client.destroyed && socket.destroyed)).toBe(
        true
      );
      expect(vi.getTimerCount()).toBe(baselineTimers);
    }
  );

  it("does not log in after an administrator directory error and retains sanitized 503 handling", () => {
    const { attempt, clients, logger, baselineTimers } = fixture("admin-unavailable");
    const pending = attempt();
    expect(pending.response.statusCode).toBe(503);
    expect(pending.response.json).toHaveBeenCalledWith({
      error: "Directory service unavailable. Please try again later.",
    });
    expect(pending.next).toHaveBeenCalledTimes(1);
    expect(pending.logIn).not.toHaveBeenCalled();
    expect(logger.mock.calls).toEqual([["Authentication service error"]]);
    expect(clients.every(({ client, socket }) => client.destroyed && socket.destroyed)).toBe(true);
    expect(vi.getTimerCount()).toBe(baselineTimers);
  });

  it("does not release disconnected capacity while a real ldapjs connection is still pending", () => {
    const { attempt, connectingSockets } = fixture("connecting-user");
    const pending = Array.from({ length: 8 }, () => attempt());
    vi.advanceTimersByTime(1);
    expect(connectingSockets).toHaveLength(8);
    pending[0]!.response.emit("close");
    expect(pending[0]!.next).not.toHaveBeenCalled();
    expect(attempt().response.statusCode).toBe(429);
    vi.advanceTimersByTime(5_000);
    expect(connectingSockets[0]!.destroyed).toBe(true);
    expect(pending[0]!.next).toHaveBeenCalledTimes(1);
    expect(pending[0]!.logIn).not.toHaveBeenCalled();
    expect(attempt().response.statusCode).not.toBe(429);
  });

  it("rejects an administrator success past the deadline even before the timer is dispatched", () => {
    const { attempt, completions } = fixture("partial-admin");
    const pending = attempt();
    vi.setSystemTime(Date.now() + 16_000);
    completions[1]!(null, { uid: "late-success" });
    expect(pending.response.statusCode).toBe(503);
    expect(pending.logIn).not.toHaveBeenCalled();
    expect(pending.next).toHaveBeenCalledTimes(1);
  });

  it("destroys a real late connection before completing disconnected authentication", async () => {
    const { attempt, connectingSockets, completions } = fixture("connecting-user");
    const pending = attempt();
    vi.advanceTimersByTime(1);
    pending.response.emit("close");
    expect(pending.next).not.toHaveBeenCalled();
    connectingSockets[0]!.emit("connect");
    await vi.advanceTimersByTimeAsync(0);
    expect(connectingSockets[0]!.destroyed).toBe(true);
    expect(pending.next).toHaveBeenCalledTimes(1);
    completions[0]!(null, { uid: "late-success" });
    expect(pending.logIn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60_000);
    expect(pending.next).toHaveBeenCalledTimes(1);
  });
});
