import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

async function subject() {
  vi.resetModules();
  return import("@/composables/platform/useInstallation");
}
function response(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}
beforeEach(() => vi.stubGlobal("fetch", vi.fn()));
afterEach(() => vi.unstubAllGlobals());

describe("installer authority", () => {
  it("does not resurrect a cleared installer session from a late unlock response", async () => {
    const { useInstallation } = await subject();
    const setup = useInstallation();
    let resolve!: (value: Response) => void;
    vi.mocked(fetch).mockImplementationOnce(
      () =>
        new Promise<Response>((done) => {
          resolve = done;
        })
    );
    const pending = setup.unlock("transient");
    setup.clearInstaller();
    resolve(response({ csrfToken: "late", stage: "administrator" }));
    await expect(pending).rejects.toThrow("cancelled");
    expect(setup.stage.value).toBeNull();
  });

  it.each([null, {}, { schema: "owned", privileges: "unverified" }])(
    "rejects an incomplete privilege report rather than enabling initialisation: %j",
    async (report) => {
      const { useInstallation } = await subject();
      const setup = useInstallation();
      vi.mocked(fetch)
        .mockResolvedValueOnce(response({ csrfToken: "csrf", stage: "database" }))
        .mockResolvedValueOnce(response(report));
      await setup.unlock("token");
      await expect(setup.checkDatabase()).rejects.toThrow("Database verification");
    }
  );
  it("keeps authority in memory and attaches CSRF only to same-origin setup POSTs", async () => {
    const { useInstallation } = await subject();
    const setup = useInstallation();
    const storage = { setItem: vi.fn(), getItem: vi.fn() };
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("sessionStorage", storage);
    vi.mocked(fetch)
      .mockResolvedValueOnce(response({ csrfToken: "csrf", stage: "database" }))
      .mockResolvedValueOnce(
        response({ schema: "owned", account: "installer", version: "8.4", privileges: "verified" })
      );
    await setup.unlock("operator-secret");
    expect(setup.stage.value).toBe("database");
    await setup.checkDatabase();
    expect(fetch).toHaveBeenNthCalledWith(
      1,
      "/api/installation/unlock",
      expect.objectContaining({
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: "operator-secret" }),
      })
    );
    expect(fetch).toHaveBeenNthCalledWith(
      2,
      "/api/installation/database",
      expect.objectContaining({
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", "X-Installation-CSRF": "csrf" },
        body: "{}",
      })
    );
    expect(storage.setItem).not.toHaveBeenCalled();
    setup.clearInstaller();
    expect(setup.stage.value).toBeNull();
    await expect(setup.checkDatabase()).rejects.toThrow("Unlock installation");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("resumes the protected administrator phase and forgets expired authority", async () => {
    const { useInstallation } = await subject();
    const setup = useInstallation();
    vi.mocked(fetch)
      .mockResolvedValueOnce(response({ csrfToken: "resumed", stage: "administrator" }))
      .mockResolvedValueOnce(response({ error: "Installer session expired. Unlock again." }, 401));
    await setup.resume();
    expect(setup.stage.value).toBe("administrator");
    await expect(setup.testLdap({ username: "ann", password: "transient" })).rejects.toThrow(
      "Installer session expired"
    );
    expect(setup.stage.value).toBeNull();
    expect(fetch).toHaveBeenNthCalledWith(
      1,
      "/api/installation/session",
      expect.objectContaining({ credentials: "same-origin", cache: "no-store" })
    );
  });
});

describe("installation readiness", () => {
  it("accepts all split database keys alongside existing public configuration issues", async () => {
    const { useInstallation } = await subject();
    const setup = useInstallation();
    const issues = [
      { key: "DATABASE_HOST", reason: "missing" },
      { key: "DATABASE_PORT", reason: "invalid" },
      { key: "DATABASE_NAME", reason: "missing" },
      { key: "DATABASE_USERNAME", reason: "missing" },
      { key: "DATABASE_PASSWORD", reason: "invalid" },
      ...[
        "DATABASE_URL",
        "SESSION_SECRET",
        "INSTALLATION_TOKEN",
        "LDAP_URL",
        "LDAP_BASE_DN",
        "LDAP_BIND_DN",
        "LDAP_BIND_CREDENTIALS",
      ].map((key) => ({ key, reason: "invalid" })),
    ];
    vi.mocked(fetch).mockResolvedValueOnce(
      response({ state: "unavailable", configuration: { issues, canUnlock: false } })
    );
    expect(await setup.refreshStatus()).toBe("unavailable");
    expect(setup.statusFailure.value).toBeNull();
    expect(setup.configuration.value?.issues).toEqual(issues);
    expect(setup.configuration.value?.canUnlock).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("bounds an unresponsive status request so setup does not spin forever", async () => {
    vi.useFakeTimers();
    try {
      const { useInstallation } = await subject();
      vi.mocked(fetch).mockImplementation(
        (_url, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(new Error("timeout")), {
              once: true,
            });
          })
      );
      const setup = useInstallation();
      const pending = setup.refreshStatus();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(setup.state.value).toBe("unavailable");
      expect(setup.statusFailure.value).toBe("request-failed");
      await pending;
    } finally {
      vi.useRealTimers();
    }
  });
  it("does not expose unrecognised configuration fields and discards stale diagnostics on retry", async () => {
    const { useInstallation } = await subject();
    const setup = useInstallation();
    vi.mocked(fetch).mockResolvedValueOnce(
      response({
        state: "unavailable",
        configuration: {
          issues: [{ key: "DATABASE_URL", reason: "missing" }],
          canUnlock: false,
        },
      })
    );
    await setup.refreshStatus();
    expect(setup.configuration.value?.issues).toEqual([{ key: "DATABASE_URL", reason: "missing" }]);
    vi.mocked(fetch).mockResolvedValueOnce(
      response({
        state: "unavailable",
        configuration: {
          issues: [{ key: "mysql://credential-value.invalid/private", reason: "missing" }],
          canUnlock: false,
        },
      })
    );
    await setup.refreshStatus();
    expect(setup.configuration.value).toBeNull();
    expect(setup.statusFailure.value).toBe("response-invalid");
    vi.mocked(fetch).mockResolvedValueOnce(response({ state: "setup" }));
    await setup.refreshStatus();
    expect(setup.configuration.value).toBeNull();
    expect(setup.statusFailure.value).toBeNull();
  });
  it.each(["network", "http", "malformed"])(
    "fails closed on %s failure and permits an explicit retry",
    async (failure) => {
      const { useInstallation, installationRouteDecision } = await subject();
      if (failure === "network") vi.mocked(fetch).mockRejectedValue(new Error("offline"));
      else
        vi.mocked(fetch).mockResolvedValue(
          response(failure === "http" ? { state: "ready" } : {}, failure === "http" ? 503 : 200)
        );
      expect(await installationRouteDecision("/employees")).toEqual({ path: "/setup" });
      expect(useInstallation().state.value).toBe("unavailable");
      expect(await installationRouteDecision("/setup")).toBe(true);
      vi.mocked(fetch).mockResolvedValue(response({ state: "ready" }));
      await useInstallation().refreshStatus();
      expect(await installationRouteDecision("/setup")).toEqual({ path: "/login" });
      expect(await installationRouteDecision("/employees")).toBe(true);
    }
  );

  it.each(["setup", "blocked", "unavailable"])(
    "preempts every ordinary route when %s",
    async (state) => {
      const { installationRouteDecision } = await subject();
      vi.mocked(fetch).mockResolvedValue(response({ state }));
      for (const path of ["/", "/login", "/employees", "/unknown"]) {
        expect(await installationRouteDecision(path)).toEqual({ path: "/setup" });
      }
      expect(await installationRouteDecision("/setup")).toBe(true);
    }
  );
  it("shares a single fail-closed readiness read across the router and shell and refreshes explicitly", async () => {
    const { useInstallation } = await subject();
    const first = useInstallation();
    const second = useInstallation();
    vi.mocked(fetch).mockResolvedValue(response({ state: "setup" }));
    expect(first.state.value).toBeNull();
    expect(await Promise.all([first.ensureStatus(), second.ensureStatus()])).toEqual([
      "setup",
      "setup",
    ]);
    expect(fetch).toHaveBeenCalledTimes(1);
    vi.mocked(fetch).mockResolvedValue(response({ state: "ready" }));
    expect(await first.ensureStatus()).toBe("setup");
    expect(await second.refreshStatus()).toBe("ready");
    expect(first.state.value).toBe("ready");
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
