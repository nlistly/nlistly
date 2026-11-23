import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { EmployeeSummary } from "@nlistly/shared";
import {
  useCurrentUser,
  isPanelMember,
  clearSession,
  adoptSession,
  accessError,
  sessionState,
  type CurrentUser,
} from "../useCurrentUser";

function me(overrides: Partial<CurrentUser> = {}): CurrentUser {
  return {
    username: "ann",
    displayName: "Ann A",
    role: "recruiter",
    employeeId: 42,
    firstName: "Ann",
    lastName: "A",
    preferredScheme: null,
    preferredMode: null,
    ...overrides,
  };
}

function jsonResponse(body: unknown, ok = true, status = 200) {
  return {
    ok,
    status,
    json: vi.fn().mockResolvedValue(body),
  } as unknown as Response;
}

describe("useCurrentUser", () => {
  it("keeps the sign-in revision stable on me refresh but changes it for a new login of the same employee", async () => {
    const current = useCurrentUser();
    adoptSession(me());
    const first = current.sessionRevision.value;
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(me())));
    await current.refreshMe();
    expect(current.sessionRevision.value).toBe(first);
    adoptSession(me());
    expect(current.sessionRevision.value).not.toBe(first);
    const next = current.sessionRevision.value;
    clearSession();
    expect(current.sessionRevision.value).not.toBe(next);
  });

  const fetchMock = vi.fn();

  beforeEach(() => {
    clearSession();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    clearSession();
  });

  it("refreshes employee identity without granting settings authority to a manager", async () => {
    adoptSession(me({ role: "manager", employeeId: 42 }));
    fetchMock.mockResolvedValue(jsonResponse(me({ role: "manager", employeeId: 43 })));
    const current = useCurrentUser();
    await current.refreshMe();
    expect(current.user.value).toMatchObject({ employeeId: 43, role: "manager" });
    expect(current.can("manage:settings")).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith("/api/auth/me");
  });

  it("getMe() resolves the session once and caches it", async () => {
    fetchMock.mockResolvedValue(jsonResponse(me()));
    const { user, getMe } = useCurrentUser();
    const first = await getMe();
    expect(first?.username).toBe("ann");
    expect(user.value?.username).toBe("ann");
    const second = await getMe();
    expect(second).toStrictEqual(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("rejects a named applicant-only session with no employee identity", async () => {
    fetchMock.mockResolvedValue(jsonResponse(me({ employeeId: null })));
    expect(await useCurrentUser().getMe()).toBeNull();
    expect(accessError.value).toBe(true);
    expect(useCurrentUser().can("manage:applicants")).toBe(false);
    clearSession();
    adoptSession(me({ employeeId: null }));
    expect(accessError.value).toBe(true);
    expect(await useCurrentUser().getMe()).toBeNull();
  });

  it("load() is a backward-compatible alias of getMe() with the same dedupe", async () => {
    fetchMock.mockResolvedValue(jsonResponse(me()));
    const { load, getMe, user } = useCurrentUser();
    await load();
    expect(user.value?.role).toBe("recruiter");
    await getMe();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("concurrent getMe() calls share a single in-flight fetch", async () => {
    let resolveFetch!: (r: Response) => void;
    fetchMock.mockReturnValue(
      new Promise<Response>((resolve) => {
        resolveFetch = resolve;
      })
    );
    const a = useCurrentUser().getMe();
    const b = useCurrentUser().getMe();
    resolveFetch(jsonResponse(me()));
    const [ra, rb] = await Promise.all([a, b]);
    expect(ra?.employeeId).toBe(42);
    expect(rb?.employeeId).toBe(42);
    expect(ra).toStrictEqual(rb);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not cache a network failure, so a later call re-fetches", async () => {
    fetchMock.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(jsonResponse(me()));
    const { getMe, user } = useCurrentUser();
    expect(await getMe()).toBeNull();
    expect(await getMe()).toStrictEqual(user.value);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("clearSession() forces a fresh read on the next getMe()", async () => {
    fetchMock.mockResolvedValue(jsonResponse(me()));
    const { getMe } = useCurrentUser();
    await getMe();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    clearSession();
    await getMe();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("sets the shared access-error flag and returns null for an account with no person record", async () => {
    fetchMock.mockResolvedValue(jsonResponse(me({ firstName: null })));
    const { getMe, user } = useCurrentUser();
    const result = await getMe();
    expect(result).toBeNull();
    expect(accessError.value).toBe(true);
    expect(user.value?.firstName).toBeNull();
  });

  it("can() grants/withholds permissions by the resolved role", async () => {
    fetchMock.mockResolvedValue(jsonResponse(me({ role: "manager" })));
    const { getMe, can } = useCurrentUser();
    await getMe();
    expect(can("manage:question-bank")).toBe(true);
    expect(can("manage:people")).toBe(true);
    expect(can("manage:security")).toBe(false);
  });

  it("can() defaults to no permissions before a session is resolved", () => {
    const { can } = useCurrentUser();
    expect(can("view:settings")).toBe(false);
  });
});

describe("sessionState", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    clearSession();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    clearSession();
  });

  it("tracks the three outcomes of a session read", async () => {
    expect(sessionState.value).toBe("unknown");

    fetchMock.mockResolvedValue(jsonResponse(null, false, 401));
    expect(await useCurrentUser().getMe()).toBeNull();
    expect(sessionState.value).toBe("signed-out");

    clearSession();
    fetchMock.mockResolvedValue(jsonResponse(me({ firstName: null })));
    expect(await useCurrentUser().getMe()).toBeNull();
    expect(accessError.value).toBe(true);
    expect(sessionState.value).toBe("signed-out");

    clearSession();
    fetchMock.mockResolvedValue(jsonResponse(me()));
    expect(await useCurrentUser().getMe()).not.toBeNull();
    expect(sessionState.value).toBe("signed-in");

    // A network failure is NOT definitive: the state stays "unknown" so
    // consumers keep the fail-closed loading state instead of redirecting.
    clearSession();
    fetchMock.mockRejectedValue(new Error("offline"));
    expect(await useCurrentUser().getMe()).toBeNull();
    expect(sessionState.value).toBe("unknown");
  });
});

describe("adoptSession", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    clearSession();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    clearSession();
  });

  it("seeds the shared session from a login response without a /me fetch", async () => {
    adoptSession(me());
    expect(fetchMock).not.toHaveBeenCalled();
    const { user, getMe } = useCurrentUser();
    expect(user.value?.username).toBe("ann");
    const resolved = await getMe();
    expect(resolved?.username).toBe("ann");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sets the access-error flag when the adopted account has no person record", async () => {
    adoptSession(me({ firstName: null }));
    expect(accessError.value).toBe(true);
    const { user, getMe } = useCurrentUser();
    expect(user.value?.firstName).toBeNull();
    expect(await getMe()).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a later refreshMe() still performs a fresh read", async () => {
    adoptSession(me());
    fetchMock.mockResolvedValue(jsonResponse(me({ role: "admin" })));
    const { refreshMe } = useCurrentUser();
    const fresh = await refreshMe();
    expect(fresh?.role).toBe("admin");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("roleless application access boundary", () => {
  beforeEach(clearSession);
  afterEach(() => {
    clearSession();
    vi.unstubAllGlobals();
  });
  it.each(["success", "401", "failure"])(
    "does not let an old auth/me %s overwrite a newer roleless adoption",
    async (outcome) => {
      let finish!: (value: Response) => void;
      let fail!: (cause: Error) => void;
      vi.stubGlobal(
        "fetch",
        vi.fn(
          () =>
            new Promise<Response>((resolve, reject) => {
              finish = resolve;
              fail = reject;
            })
        )
      );
      const read = useCurrentUser().getMe();
      adoptSession(me({ role: null }));
      if (outcome === "failure") fail(new Error("Old request failed"));
      else
        finish(
          outcome === "401" ? jsonResponse(null, false, 401) : jsonResponse(me({ role: "admin" }))
        );
      expect(await read).toBeNull();
      expect(accessError.value).toBe(true);
      expect(sessionState.value).toBe("signed-out");
      expect(useCurrentUser().user.value?.role).toBeNull();
      expect(await useCurrentUser().getMe()).toBeNull();
    }
  );
  it("clears a previously usable session on a definitive auth/me revocation", async () => {
    adoptSession(me());
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(null, false, 401)));
    const current = useCurrentUser();
    expect(await current.refreshMe()).toBeNull();
    expect(sessionState.value).toBe("signed-out");
    expect(current.user.value).toBeNull();
    expect(current.can("view:org")).toBe(false);
  });
  it("retains the explicit no-app-access state if a later refresh of a roleless identity fails", async () => {
    adoptSession(me({ role: null }));
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Offline refresh")));
    expect(await useCurrentUser().refreshMe()).toBeNull();
    expect(accessError.value).toBe(true);
    expect(sessionState.value).toBe("signed-out");
  });
  it("rejects a named positive-ID roleless login adoption without granting basic app access", async () => {
    adoptSession(me({ role: null }));
    expect(accessError.value).toBe(true);
    expect(sessionState.value).toBe("signed-out");
    expect(await useCurrentUser().getMe()).toBeNull();
    expect(useCurrentUser().can("view:org")).toBe(false);
  });
  it("treats a fresh roleless auth/me response as a definitive cached no-app-access state", async () => {
    const fetch = vi.fn().mockResolvedValue(jsonResponse(me({ role: null })));
    vi.stubGlobal("fetch", fetch);
    const current = useCurrentUser();
    expect(await current.getMe()).toBeNull();
    expect(accessError.value).toBe(true);
    expect(sessionState.value).toBe("signed-out");
    expect(await current.getMe()).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("revokes an existing usable session when auth/me refresh returns a null role", async () => {
    adoptSession(me({ role: "admin" }));
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(me({ role: null }))));
    const current = useCurrentUser();
    expect(await current.refreshMe()).toBeNull();
    expect(accessError.value).toBe(true);
    expect(sessionState.value).toBe("signed-out");
    expect(current.can("manage:security")).toBe(false);
  });
});

describe("isPanelMember", () => {
  const members: EmployeeSummary[] = [
    { id: 1, firstName: "One", lastName: "One", namecode: "1-1" },
    { id: 2, firstName: "Two", lastName: "Two", namecode: "1-2" },
  ];

  it("returns true when the person id is on the panel", () => {
    expect(isPanelMember(1, members)).toBe(true);
    expect(isPanelMember(2, members)).toBe(true);
  });

  it("returns false for an id not on the panel", () => {
    expect(isPanelMember(99, members)).toBe(false);
  });

  it("returns false for null/undefined person ids (no session yet)", () => {
    expect(isPanelMember(null, members)).toBe(false);
    expect(isPanelMember(undefined, members)).toBe(false);
  });

  it("returns false for an empty panel regardless of id", () => {
    expect(isPanelMember(1, [])).toBe(false);
  });
});
