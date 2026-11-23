import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { useCapabilityPageAccess } from "../useCapabilityPageAccess";
import { useHistoricalImportAccess } from "../../transfer/useHistoricalImportAccess";
import { clearSession, type CurrentUser } from "../../platform/useCurrentUser";

const me: CurrentUser = {
  username: "fixture",
  employeeId: 4,
  firstName: "Fixture",
  lastName: "User",
  displayName: null,
  role: "user",
  preferredMode: null,
  preferredScheme: null,
};
const state = useCapabilityPageAccess();
const reply = (body: unknown, ok = true) => ({ ok, json: async () => body }) as Response;
beforeEach(() => clearSession());
afterEach(() => {
  clearSession();
  vi.unstubAllGlobals();
});

it.each([
  [
    { employeeId: 4, disciplineIds: [], hasDirectReports: true, teamIds: [] },
    { team: true, discipline: false },
  ],
  [
    { employeeId: 4, disciplineIds: [10], hasDirectReports: false, teamIds: [7] },
    { team: false, discipline: true },
  ],
  [
    { employeeId: 4, disciplineIds: [], hasDirectReports: "true", teamIds: [7] },
    { team: false, discipline: false },
  ],
  [
    { employeeId: 8, disciplineIds: [10], hasDirectReports: true },
    { team: false, discipline: false },
  ],
  [
    { employeeId: 4, disciplineIds: ["10"], hasDirectReports: true },
    { team: false, discipline: false },
  ],
])(
  "derives eligibility from validated current facts, not security tier or team membership",
  async (context, expected) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => reply(context))
    );
    expect(await state.refresh({ ...me, role: "manager" })).toEqual(expected);
    expect(state.allowed.value).toEqual(expected);
  }
);

it("shares one appointment read with historical import and revokes both hints on refresh", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(reply({ employeeId: 4, disciplineIds: [10], hasDirectReports: true }))
    .mockResolvedValueOnce(reply({ employeeId: 4, disciplineIds: [], hasDirectReports: false }));
  vi.stubGlobal("fetch", fetch);
  await Promise.all([state.ensure(me), useHistoricalImportAccess().ensure(me)]);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(state.allowed.value).toEqual({ team: true, discipline: true });
  await state.refresh(me);
  expect(state.allowed.value).toEqual({ team: false, discipline: false });
  expect(useHistoricalImportAccess().allowed.value).toBe(false);
});

it("ignores a late grant after switching identity and clears grants on session reset", async () => {
  let resolve!: (response: Response) => void;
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
  expect(await state.ensure({ ...me, employeeId: 8, username: "admin", role: "admin" })).toEqual({
    team: true,
    discipline: true,
  });
  resolve(reply({ employeeId: 4, disciplineIds: [10], hasDirectReports: true }));
  expect(await pending).toEqual({ team: false, discipline: false });
  expect(state.allowed.value).toEqual({ team: true, discipline: true });
  clearSession();
  expect(state.allowed.value).toEqual({ team: false, discipline: false });
});

it("fails closed during a failed refresh and lets administrators enter without a context fetch", async () => {
  const fetch = vi.fn().mockResolvedValue(reply({}, false));
  vi.stubGlobal("fetch", fetch);
  expect(await state.ensure({ ...me, role: "admin" })).toEqual({ team: true, discipline: true });
  expect(fetch).not.toHaveBeenCalled();
  expect(await state.refresh(me)).toEqual({ team: false, discipline: false });
  expect(state.allowed.value).toEqual({ team: false, discipline: false });
});
