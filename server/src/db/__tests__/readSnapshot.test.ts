import { describe, expect, it, vi } from "vitest";
import type { Pool, PoolClient } from "pg";
import {
  createConnectionAwareDatabase,
  createPostgresSnapshotDatabase,
  readDatabaseSnapshot,
  type SnapshotDatabase,
} from "../readSnapshot.js";

type Transaction = Parameters<Parameters<SnapshotDatabase["transaction"]>[0]>[0];
function fixture() {
  const base = {
    marker: "pool",
    select() {
      return this.marker;
    },
    transaction: vi.fn(async (action: (tx: Transaction) => Promise<unknown>) =>
      action(write as unknown as Transaction)
    ),
  };
  const read = {
    marker: "read",
    select() {
      return this.marker;
    },
  };
  const write = {
    marker: "write",
    select() {
      return this.marker;
    },
  };
  const runner = vi.fn();
  const database = createConnectionAwareDatabase(
    base as unknown as SnapshotDatabase,
    async (action) => {
      runner();
      return action(read as unknown as Transaction);
    }
  );
  return { base, database, runner, read };
}
describe("connection-aware read snapshot adapter", () => {
  it("resolves captured methods at invocation time and preserves their receiver", async () => {
    const { database } = fixture();
    const select = database.select;
    expect(select()).toBe("pool");
    await readDatabaseSnapshot(database, async () => {
      expect(select()).toBe("read");
    });
    expect(select()).toBe("pool");
  });
  it("reuses nested explicit read-only snapshots without savepoints", async () => {
    const { database, runner, base, read } = fixture();
    await readDatabaseSnapshot(database, async () => {
      await database.transaction(
        async (tx) => {
          expect(tx).toBe(read);
        },
        { isolationLevel: "repeatable read", accessMode: "read only" }
      );
      await readDatabaseSnapshot(database, async (tx) => {
        expect(tx).toBe(read);
      });
    });
    expect(runner).toHaveBeenCalledTimes(1);
    expect(base.transaction).not.toHaveBeenCalled();
  });
  it("refuses nested writes or implicit transactions inside a read snapshot", async () => {
    const { database, base } = fixture();
    await readDatabaseSnapshot(database, async () => {
      await expect(
        database.transaction(async () => undefined, { isolationLevel: "read committed" })
      ).rejects.toThrow("inside a read snapshot");
      expect(database.select()).toBe("read");
    });
    expect(base.transaction).not.toHaveBeenCalled();
    await database.transaction(
      async (tx) => {
        expect(tx.select()).toBe("write");
      },
      { isolationLevel: "read committed" }
    );
    expect(base.transaction).toHaveBeenCalledTimes(1);
  });
  it("invalidates detached async readers after completion or abort", async () => {
    const { database } = fixture();
    let resume!: () => void;
    let detached!: Promise<unknown>;
    await readDatabaseSnapshot(database, async () => {
      detached = new Promise<void>((resolve) => {
        resume = resolve;
      }).then(() => database.select());
    });
    resume();
    await expect(detached).rejects.toThrow("Read snapshot has ended");
    const controller = new AbortController();
    const pending = readDatabaseSnapshot(
      database,
      async () => {
        controller.abort();
        await new Promise(() => {});
      },
      { signal: controller.signal }
    );
    await expect(pending).rejects.toThrow();
    expect(database.select()).toBe("pool");
  });
  it("rejects a raw injected database instead of silently bypassing snapshot dependency", () => {
    const { base } = fixture();
    expect(() =>
      readDatabaseSnapshot(base as unknown as SnapshotDatabase, async () => undefined)
    ).toThrow("connection-aware snapshot database");
  });
});

describe("PostgreSQL snapshot lease cancellation", () => {
  function acquisitionFixture() {
    let deliver!: (connection: PoolClient) => void;
    let fail!: (error: Error) => void;
    const lease = new Promise<PoolClient>((resolve, reject) => {
      deliver = resolve;
      fail = reject;
    });
    const pool = { connect: vi.fn(() => lease) };
    const connection = {
      release: vi.fn(),
      on: vi.fn(),
      removeListener: vi.fn(),
      query: vi.fn().mockResolvedValue({
        rows: [{ pid: 123, started: "2026-11-18 00:00:00.123456+00" }],
        rowCount: 1,
      }),
    };
    const control = vi.fn();
    const database = createPostgresSnapshotDatabase(pool as unknown as Pool, control);
    const controller = new AbortController();
    const action = vi.fn();
    return {
      pool,
      connection,
      control,
      database,
      controller,
      action,
      deliver: () => deliver(connection as unknown as PoolClient),
      fail,
    };
  }
  it("propagates acquisition failure and removes its abort listener", async () => {
    const f = acquisitionFixture();
    const remove = vi.spyOn(f.controller.signal, "removeEventListener");
    const error = new Error("pool closed during acquisition");
    const pending = readDatabaseSnapshot(f.database, f.action, { signal: f.controller.signal });
    const rejected = expect(pending).rejects.toBe(error);
    f.fail(error);
    await rejected;
    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
    f.controller.abort();
    expect(f.action).not.toHaveBeenCalled();
    expect(f.control).not.toHaveBeenCalled();
    expect(f.connection.release).not.toHaveBeenCalled();
  });
  it("consumes acquisition rejection after a queued abort without replacing the caller reason", async () => {
    const f = acquisitionFixture();
    const reason = new Error("queued caller left");
    const pending = readDatabaseSnapshot(f.database, f.action, { signal: f.controller.signal });
    const rejected = expect(pending).rejects.toBe(reason);
    f.controller.abort(reason);
    await rejected;
    f.fail(new Error("late acquisition failure"));
    await new Promise((resolve) => setImmediate(resolve));
    expect(f.action).not.toHaveBeenCalled();
    expect(f.control).not.toHaveBeenCalled();
    expect(f.connection.release).not.toHaveBeenCalled();
  });
  it("releases without SQL or termination when abort lands between lease resolution and the transaction continuation", async () => {
    const f = acquisitionFixture();
    const reason = new Error("abort at acquisition boundary");
    const pending = readDatabaseSnapshot(f.database, f.action, { signal: f.controller.signal });
    const rejected = expect(pending).rejects.toBe(reason);
    f.deliver();
    queueMicrotask(() => f.controller.abort(reason));
    await rejected;
    expect(f.connection.release).toHaveBeenCalledTimes(1);
    expect(f.connection.query).not.toHaveBeenCalled();
    expect(f.action).not.toHaveBeenCalled();
    expect(f.control).not.toHaveBeenCalled();
  });
  it("does not request a lease for an already aborted caller", async () => {
    const f = acquisitionFixture();
    f.controller.abort(new Error("already disconnected"));
    await expect(
      readDatabaseSnapshot(f.database, f.action, { signal: f.controller.signal })
    ).rejects.toThrow("already disconnected");
    expect(f.pool.connect).not.toHaveBeenCalled();
    expect(f.control).not.toHaveBeenCalled();
  });
  it("rejects while acquisition is pending and releases a late unused lease exactly once", async () => {
    let deliver!: (connection: PoolClient) => void;
    const lease = new Promise<PoolClient>((resolve) => {
      deliver = resolve;
    });
    const pool = { connect: vi.fn(() => lease) };
    const connection = { release: vi.fn(), query: vi.fn() };
    const control = vi.fn();
    const database = createPostgresSnapshotDatabase(pool as unknown as Pool, control);
    const controller = new AbortController();
    const reason = new Error("client disconnected while queued");
    const action = vi.fn();
    const outcome = readDatabaseSnapshot(database, action, { signal: controller.signal }).then(
      () => "unexpected success",
      (error: unknown) => error
    );
    try {
      expect(pool.connect).toHaveBeenCalledTimes(1);
      controller.abort(reason);
      expect(
        await Promise.race([
          outcome,
          new Promise((resolve) => setTimeout(() => resolve("still queued"), 50)),
        ])
      ).toBe(reason);
    } finally {
      deliver(connection as unknown as PoolClient);
      await outcome;
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(connection.release).toHaveBeenCalledTimes(1);
    expect(connection.query).not.toHaveBeenCalled();
    expect(action).not.toHaveBeenCalled();
    expect(control).not.toHaveBeenCalled();
  });
  it("observes a failed cancellation control immediately even while transaction setup is still pending", async () => {
    const f = acquisitionFixture();
    let finishQuery!: () => void;
    let queryStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      queryStarted = resolve;
    });
    f.connection.query
      .mockImplementationOnce(async () => ({
        rows: [{ pid: 123, started: "2026-11-18 00:00:00.123456+00" }],
        rowCount: 1,
      }))
      .mockImplementationOnce(() => {
        queryStarted();
        return new Promise((resolve) => {
          finishQuery = () => resolve({ rows: [], rowCount: 0 });
        });
      });
    const failure = new Error("control connection refused");
    f.control.mockRejectedValue(failure);
    const pending = readDatabaseSnapshot(f.database, f.action, { signal: f.controller.signal });
    const rejected = expect(pending).rejects.toBe(failure);
    f.deliver();
    await started;
    f.controller.abort(new Error("client disconnected during transaction setup"));
    await new Promise((resolve) => setImmediate(resolve));
    finishQuery();
    await rejected;
    expect(f.connection.release).toHaveBeenCalledExactlyOnceWith(true);
    expect(f.action).not.toHaveBeenCalled();
  });
  it.each(["42501", "57014", "08006"])(
    "cleans the control connection and propagates %s while discarding the active lease",
    async (code) => {
      const f = acquisitionFixture();
      const error = Object.assign(new Error(code), { code });
      const control = {
        query: vi.fn().mockRejectedValue(error),
        end: vi.fn().mockResolvedValue(undefined),
      };
      f.control.mockResolvedValue(control);
      const reason = new Error("active caller disconnected");
      f.action.mockImplementation(async () => {
        f.controller.abort(reason);
        await new Promise(() => {});
      });
      const pending = readDatabaseSnapshot(f.database, f.action, { signal: f.controller.signal });
      const rejected = expect(pending).rejects.toBe(error);
      f.deliver();
      await rejected;
      expect(control.query).toHaveBeenCalledExactlyOnceWith(
        expect.stringContaining("pg_terminate_backend"),
        [123, "2026-11-18 00:00:00.123456+00"]
      );
      expect(control.end).toHaveBeenCalledTimes(1);
      expect(f.control).toHaveBeenCalledTimes(1);
      expect(f.connection.release).toHaveBeenCalledExactlyOnceWith(true);
    }
  );
});
