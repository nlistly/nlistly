import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    setupFiles: ["./vitest.setup.ts"],
    // Never discover emitted or obsolete test copies in dist after a build.
    include: ["src/**/*.test.ts"],
    // Isolate each file's environment without exceeding host PID limits.
    pool: "forks",
    maxWorkers: 1,
    fileParallelism: false,
  },
});
