import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { HomeActionsResponse } from "@nlistly/shared";
import { useHomeActions } from "../useHomeActions";

function jsonResponse(body: unknown, ok = true, status = 200) {
  return {
    ok,
    status,
    json: vi.fn().mockResolvedValue(body),
  } as unknown as Response;
}

function homeActionsResponse(overrides: Partial<HomeActionsResponse> = {}): HomeActionsResponse {
  return {
    role: "user",
    actions: [
      {
        id: "screen-cvs",
        label: "CVs to screen",
        icon: "mdi-clipboard-text-search-outline",
        count: 3,
        minRole: "user",
      },
      {
        id: "upcoming-interviews",
        label: "Upcoming interviews",
        icon: "mdi-calendar-clock-outline",
        count: 0,
        minRole: "user",
      },
      {
        id: "publish-notes",
        label: "Notes to publish",
        icon: "mdi-note-edit-outline",
        count: 1,
        minRole: "user",
      },
    ],
    ...overrides,
  };
}

describe("useHomeActions", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("load() fetches /api/home-actions and populates the actions and role", async () => {
    fetchMock.mockResolvedValue(jsonResponse(homeActionsResponse({ role: "recruiter" })));
    const { actions, role, loading, error, load } = useHomeActions();

    const result = await load();
    expect(result).toBe(actions.value);
    expect(actions.value.map((a) => a.id)).toEqual([
      "screen-cvs",
      "upcoming-interviews",
      "publish-notes",
    ]);
    expect(role.value).toBe("recruiter");
    expect(error.value).toBe("");
    expect(loading.value).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith("/api/home-actions");
  });

  it("uses mine on the count API and only commits the latest reload, including delayed JSON", async () => {
    let finish!: (body: HomeActionsResponse) => void;
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: () =>
        new Promise<HomeActionsResponse>((resolve) => {
          finish = resolve;
        }),
    } as Response);
    const state = useHomeActions();
    const old = state.load("visible");
    await Promise.resolve();
    fetchMock.mockResolvedValueOnce(jsonResponse(homeActionsResponse({ actions: [] })));
    await state.load("mine");
    expect(fetchMock).toHaveBeenLastCalledWith("/api/home-actions?context=mine");
    finish(homeActionsResponse());
    await old;
    expect(state.actions.value).toEqual([]);
    expect(state.loaded.value).toBe(true);
  });

  it("a 401 (no session) is treated as an empty list, not an error - the home page stays public", async () => {
    fetchMock.mockResolvedValue(jsonResponse(null, false, 401));
    const { actions, role, error, load } = useHomeActions();

    const result = await load();
    expect(result).toEqual([]);
    expect(actions.value).toEqual([]);
    expect(role.value).toBeNull();
    expect(error.value).toBe("");
  });

  it("a non-401 failure sets a descriptive error and leaves the actions empty", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ error: "boom" }, false, 500));
    const { actions, error, load } = useHomeActions();

    await load();
    expect(actions.value).toEqual([]);
    expect(error.value).toBe("Unable to load your action list.");
  });

  it("a network failure (fetch rejects) sets the error and resolves without throwing", async () => {
    fetchMock.mockRejectedValue(new Error("offline"));
    const { actions, error, load } = useHomeActions();

    const result = await load();
    expect(result).toEqual([]);
    expect(actions.value).toEqual([]);
    expect(error.value).toBe("offline");
  });

  it("countFor(id) returns the count for a known action id", async () => {
    fetchMock.mockResolvedValue(jsonResponse(homeActionsResponse()));
    const { load, countFor } = useHomeActions();
    await load();
    expect(countFor("screen-cvs")).toBe(3);
    expect(countFor("upcoming-interviews")).toBe(0);
    expect(countFor("publish-notes")).toBe(1);
  });

  it("countFor(id) returns 0 for an id not in the list", async () => {
    fetchMock.mockResolvedValue(jsonResponse(homeActionsResponse()));
    const { load, countFor } = useHomeActions();
    await load();
    expect(countFor("schedule-interviews")).toBe(0);
    expect(countFor("no-such-action")).toBe(0);
  });

  it("countFor(id) is 0 before load() has populated the list", () => {
    const { countFor } = useHomeActions();
    expect(countFor("screen-cvs")).toBe(0);
  });
});
