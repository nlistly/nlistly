import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CurrentUser } from "../../platform/useCurrentUser";
import { adoptSession, clearSession } from "../../platform/useCurrentUser";
import { useHistoricalImportAccess } from "../useHistoricalImportAccess";
const me: CurrentUser = {
  username: "fixture",
  employeeId: 4,
  firstName: "Fixture",
  lastName: "Lead",
  displayName: null,
  role: "user",
  preferredMode: null,
  preferredScheme: null,
};
const state = useHistoricalImportAccess();
const reply = (body: unknown, status = 200) =>
  ({ ok: status === 200, status, json: async () => body }) as Response;
beforeEach(() => state.reset());
afterEach(() => vi.unstubAllGlobals());
it("grants administrator import access without granting a new app role or reading private history", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  expect(await state.ensure({ ...me, role: "admin" })).toBe(true);
  expect(fetch).not.toHaveBeenCalled();
});
it("uses current appointment context for baseline-user leads and rechecks it on protected entry", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(reply({ employeeId: 4, disciplineIds: [10] }))
    .mockResolvedValueOnce(reply({ employeeId: 4, disciplineIds: [] }));
  vi.stubGlobal("fetch", fetch);
  expect(await state.ensure(me)).toBe(true);
  expect(await state.ensure(me)).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(await state.refresh(me)).toBe(false);
  expect(state.allowed.value).toBe(false);
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    "/api/capability/context",
    "/api/capability/context",
  ]);
});
it.each([null, { ...me, role: null }, { ...me, employeeId: null }])(
  "denies unusable identities without fetching context",
  async (identity) => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    expect(await state.ensure(identity)).toBe(false);
    expect(state.allowed.value).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  }
);
it.each([
  { employeeId: 8, disciplineIds: [10] },
  { employeeId: 4, disciplineIds: [] },
  { employeeId: 4, disciplineIds: ["10"] },
])("fails closed for absent, malformed or wrong-identity appointments", async (context) => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => reply(context))
  );
  expect(await state.refresh(me)).toBe(false);
});
it("clears stale grants while checking and ignores replies after identity reset", async () => {
  let resolve!: (value: Response) => void;
  vi.stubGlobal(
    "fetch",
    vi.fn(
      () =>
        new Promise<Response>((done) => {
          resolve = done;
        })
    )
  );
  const pending = state.ensure(me);
  expect(state.allowed.value).toBe(false);
  state.reset();
  resolve(reply({ employeeId: 4, disciplineIds: [10] }));
  expect(await pending).toBe(false);
  expect(state.allowed.value).toBe(false);
});
it("does not turn a context failure into import authority and permits retry", async () => {
  const fetch = vi
    .fn()
    .mockRejectedValueOnce(new Error("network"))
    .mockResolvedValueOnce(reply({ employeeId: 4, disciplineIds: [10] }));
  vi.stubGlobal("fetch", fetch);
  expect(await state.ensure(me)).toBe(false);
  expect(await state.ensure(me)).toBe(true);
});
it("drops retained appointment hints on sign-out and same-identity reauthentication", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => reply({ employeeId: 4, disciplineIds: [10] }))
  );
  adoptSession(me);
  expect(await state.ensure(me)).toBe(true);
  clearSession();
  expect(state.allowed.value).toBe(false);
  adoptSession(me);
  expect(await state.ensure(me)).toBe(true);
  adoptSession(me);
  expect(state.allowed.value).toBe(false);
  clearSession();
});
