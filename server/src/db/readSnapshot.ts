import { AsyncLocalStorage } from "node:async_hooks";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Client, Pool, PoolClient } from "pg";
import * as schema from "./schema.js";

export type SnapshotDatabase = NodePgDatabase<typeof schema>;
type Transaction = Parameters<Parameters<SnapshotDatabase["transaction"]>[0]>[0];
export type ReadSnapshotOptions = { signal?: AbortSignal };
type ReadTransaction = <T>(
  action: (tx: Transaction) => Promise<T>,
  options?: ReadSnapshotOptions
) => Promise<T>;
const readers = new WeakMap<SnapshotDatabase, ReadTransaction>();

function aborted(signal?: AbortSignal) {
  if (signal?.aborted) throw signal.reason ?? new Error("Read snapshot aborted");
}
function cancellable<T>(action: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return action;
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason ?? new Error("Read snapshot aborted"));
    signal.addEventListener("abort", abort, { once: true });
    action.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    if (signal.aborted) abort();
  });
}

/** One binding per database, not a process-wide mutable connection. Read-only
 * nested snapshots reuse the caller's connection. Locking/write transactions
 * must run outside this boundary, never silently open a second read view. */
export function createConnectionAwareDatabase(
  base: SnapshotDatabase,
  transaction: ReadTransaction
): SnapshotDatabase {
  const context = new AsyncLocalStorage<{ tx: Transaction; active: boolean } | undefined>();
  function current() {
    const bound = context.getStore();
    if (bound && !bound.active) throw new Error("Read snapshot has ended");
    return bound;
  }
  const database = new Proxy(base, {
    get(_target, key) {
      const bound = current();
      if (key === "transaction") {
        return <T>(
          action: (tx: Transaction) => Promise<T>,
          options?: Parameters<SnapshotDatabase["transaction"]>[1]
        ): Promise<T> => {
          const bound = current();
          if (bound && options?.accessMode === "read only") return action(bound.tx);
          if (bound)
            return Promise.reject(
              new Error("Cannot open a locking/write transaction inside a read snapshot")
            );
          return base.transaction(action, options);
        };
      }
      const target = bound?.tx ?? base;
      const value: unknown = Reflect.get(target, key, target);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        const receiver = current()?.tx ?? base;
        return Reflect.apply(
          Reflect.get(receiver, key, receiver) as (...values: unknown[]) => unknown,
          receiver,
          args
        );
      };
    },
  });
  readers.set(database, async (action, options) => {
    const existing = context.getStore();
    if (existing) {
      if (!existing.active) throw new Error("Read snapshot has ended");
      aborted(options?.signal);
      return action(existing.tx);
    }
    return transaction((tx) => {
      const binding = { tx, active: true };
      return context.run(binding, async () => {
        try {
          aborted(options?.signal);
          return await cancellable(action(tx), options?.signal);
        } finally {
          binding.active = false;
        }
      });
    }, options);
  });
  return database;
}

/** Explicit integration contract: raw injected stores must supply an equivalent
 * callback runner, not an ALS-only scope or an environment-dependent bypass. */
export function readDatabaseSnapshot<T>(
  database: SnapshotDatabase,
  action: (tx: Transaction) => Promise<T>,
  options?: ReadSnapshotOptions
): Promise<T> {
  const read = readers.get(database);
  if (!read) throw new Error("Operational reads require a connection-aware snapshot database");
  return read(action, options);
}

/** pg has no public API for removing a queued connect request. Settle
 * the caller on abort, but retain handlers to release any unused late lease and
 * consume a late acquisition failure. No transaction or termination belongs here. */
function acquireSnapshotConnection(pool: Pool, signal?: AbortSignal): Promise<PoolClient> {
  if (!signal) return pool.connect();
  return new Promise((resolve, reject) => {
    let waiting = true;
    const abort = () => {
      if (!waiting) return;
      waiting = false;
      signal.removeEventListener("abort", abort);
      reject(signal.reason ?? new Error("Read snapshot aborted"));
    };
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) {
      abort();
      return;
    }
    pool.connect().then(
      (connection) => {
        if (!waiting) {
          connection.release();
          return;
        }
        waiting = false;
        signal.removeEventListener("abort", abort);
        resolve(connection);
      },
      (error) => {
        waiting = false;
        signal.removeEventListener("abort", abort);
        reject(error);
      }
    );
  });
}

/** Cancel via an independent client using PID and backend_start; discard the reader lease. */
export function createPostgresSnapshotDatabase(
  pool: Pool,
  connectControl: () => Promise<Client>
): SnapshotDatabase {
  return createConnectionAwareDatabase(drizzle(pool, { schema }), async (action, options) => {
    aborted(options?.signal);
    const connection = await acquireSnapshotConnection(pool, options?.signal);
    // Abort can win after acquisition resolves but before this continuation.
    // The lease is still unused and must not enter active-query cancellation.
    if (options?.signal?.aborted) {
      connection.release();
      aborted(options.signal);
    }
    // Observe control failures immediately, even if setup SQL has not settled.
    // Re-throw at the cleanup boundary rather than leaving a rejected promise
    // unchecked until the transaction's finally block is reached.
    let backend: { pid: number; started: string } | undefined;
    let cancellation: Promise<void | { error: unknown }> | undefined;
    const abort = () => {
      if (cancellation) return;
      // Termination may arrive between statements, when pg emits a client error
      // instead of rejecting a query. Consume that error on this discarded lease.
      connection.on("error", () => {});
      cancellation = (async () => {
        if (!backend) return; // Before identity lookup only a bounded catalog SELECT can be active.
        const control = await connectControl();
        try {
          await control.query(
            "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE pid = $1 AND backend_start = $2::timestamptz AND usename = current_user AND datname = current_database()",
            [backend.pid, backend.started]
          );
        } finally {
          await control.end();
        }
      })().catch((error: unknown) => ({ error }));
    };
    options?.signal?.addEventListener("abort", abort, { once: true });
    try {
      aborted(options?.signal);
      if (options?.signal) {
        const identity = await cancellable(
          connection.query<{ pid: number; started: string }>(
            "SELECT pid, backend_start::text AS started FROM pg_stat_activity WHERE pid = pg_backend_pid()"
          ),
          options.signal
        );
        backend = identity.rows[0];
        if (!backend) throw new Error("Cannot identify snapshot backend");
        aborted(options.signal);
      }
      return await cancellable(
        drizzle(connection, { schema }).transaction(action, {
          isolationLevel: "repeatable read",
          accessMode: "read only",
        }),
        options?.signal
      );
    } finally {
      options?.signal?.removeEventListener("abort", abort);
      if (options?.signal?.aborted) {
        abort();
        const failure = await cancellation;
        connection.release(true);
        if (failure) throw failure.error;
      } else connection.release();
    }
  });
}
