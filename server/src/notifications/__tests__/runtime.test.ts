import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.useRealTimers();
});

function gate() {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { pending, release };
}

describe("notification background lifecycle", () => {
  it("does not start timers or call dependencies when delivery is disabled", async () => {
    vi.useFakeTimers();
    const { createNotificationLoop } = await import("../runtime.js");
    const scheduler = { tick: vi.fn(async () => 0) };
    const worker = { runOnce: vi.fn(async () => 0) };
    const loop = createNotificationLoop({ mode: "disabled", scheduler, worker });
    loop.start();
    loop.start();
    await vi.advanceTimersByTimeAsync(120_000);
    await loop.stop();
    await loop.stop();
    expect(scheduler.tick).not.toHaveBeenCalled();
    expect(worker.runOnce).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["preview", "live"] as const)(
    "runs %s work serially and schedules at most once per minute",
    async (mode) => {
      vi.useFakeTimers();
      vi.setSystemTime(0);
      const { createNotificationLoop } = await import("../runtime.js");
      const pending = gate();
      const scheduler = {
        tick: vi.fn(async () => {
          await pending.pending;
          return 0;
        }),
      };
      const worker = { runOnce: vi.fn(async () => 0) };
      const loop = createNotificationLoop({ mode, scheduler, worker });
      loop.start();
      loop.start();
      await vi.advanceTimersByTimeAsync(6_000);
      expect(scheduler.tick).toHaveBeenCalledTimes(1);
      expect(worker.runOnce).not.toHaveBeenCalled();
      pending.release();
      await vi.advanceTimersByTimeAsync(0);
      expect(worker.runOnce).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(scheduler.tick).toHaveBeenCalledTimes(2);
      expect(worker.runOnce.mock.calls.length).toBeGreaterThan(1);
      await loop.stop();
      expect(vi.getTimerCount()).toBe(0);
    }
  );

  it("waits for an in-flight claim on stop, then never starts another", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const { createNotificationLoop } = await import("../runtime.js");
    const pending = gate();
    const scheduler = { tick: vi.fn(async () => 0) };
    const worker = {
      runOnce: vi.fn(async () => {
        await pending.pending;
        return 1;
      }),
    };
    const loop = createNotificationLoop({ mode: "live", scheduler, worker });
    loop.start();
    await vi.advanceTimersByTimeAsync(0);
    let stopped = false;
    const stopping = loop.stop().then(() => {
      stopped = true;
    });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(stopped).toBe(false);
    expect(worker.runOnce).toHaveBeenCalledTimes(1);
    pending.release();
    await stopping;
    expect(stopped).toBe(true);
    loop.start();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(worker.runOnce).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not begin delivery when stopped during a schedule scan", async () => {
    vi.useFakeTimers();
    const { createNotificationLoop } = await import("../runtime.js");
    const pending = gate();
    const scheduler = {
      tick: vi.fn(async () => {
        await pending.pending;
        return 0;
      }),
    };
    const worker = { runOnce: vi.fn(async () => 0) };
    const loop = createNotificationLoop({ mode: "live", scheduler, worker });
    loop.start();
    const stopping = loop.stop();
    pending.release();
    await stopping;
    expect(worker.runOnce).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("backs off after a failed schedule scan even when a worker claim found backlog", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const { createNotificationLoop } = await import("../runtime.js");
    const scheduler = {
      tick: vi.fn(async () => 0).mockRejectedValueOnce(new Error("private schedule detail")),
    };
    const worker = { runOnce: vi.fn(async () => 1) };
    const onFailure = vi.fn();
    const loop = createNotificationLoop({ mode: "live", scheduler, worker, onFailure });
    try {
      loop.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(worker.runOnce).toHaveBeenCalledTimes(1);
      expect(onFailure.mock.calls).toEqual([["schedule"]]);
      await vi.advanceTimersByTimeAsync(1999);
      expect(worker.runOnce).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(worker.runOnce).toHaveBeenCalledTimes(2);
      expect(scheduler.tick).toHaveBeenCalledTimes(1);
    } finally {
      await loop.stop();
    }
    expect(vi.getTimerCount()).toBe(0);
  });

  it("recovers failed scans/claims without exposing errors or letting a logger stop recovery", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const { createNotificationLoop } = await import("../runtime.js");
    const scheduler = {
      tick: vi.fn(async () => 0).mockRejectedValueOnce(new Error("private scan detail")),
    };
    const worker = {
      runOnce: vi.fn(async () => 0).mockRejectedValueOnce(new Error("private transport detail")),
    };
    const onFailure = vi.fn(() => {
      throw new Error("observer failed");
    });
    const loop = createNotificationLoop({ mode: "live", scheduler, worker, onFailure });
    loop.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(onFailure.mock.calls).toEqual([["schedule"], ["worker"]]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(scheduler.tick).toHaveBeenCalledTimes(2);
    expect(worker.runOnce.mock.calls.length).toBeGreaterThan(1);
    await loop.stop();
    expect(vi.getTimerCount()).toBe(0);
  });
});
