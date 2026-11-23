import { describe, expect, it, vi } from "vitest";
import * as boundary from "../operationalScope.js";
const authority = vi.hoisted(() => ({ load: vi.fn(), calls: [] as string[] }));
vi.mock("../../organisation/organisation.js", () => ({ loadOrganisationScope: authority.load }));
const scope = { actorEmployeeId: 7, isAdministrator: false, employeeIds: [7, 8], orgUnitIds: [30] };
describe("operational write authority", () => {
  it("locks fresh scope and rechecks the action role before entering the mutation callback", async () => {
    authority.calls.length = 0;
    authority.load.mockImplementation(async (_tx, _username, options) => {
      expect(options).toEqual({ lock: true });
      authority.calls.push("scope");
      return scope;
    });
    const tx = {
      select: () => ({
        from: () => ({
          where: async () => {
            authority.calls.push("permission");
            return [{ securityRole: "recruiter", disabled: false }];
          },
        }),
      }),
    };
    const database = { transaction: async (callback: (value: unknown) => unknown) => callback(tx) };
    const mutate = vi.fn(async () => {
      authority.calls.push("mutation");
      expect(boundary.currentOperationalScope()).toEqual(scope);
      return 42;
    });
    expect(typeof boundary.operationalTransaction).toBe("function");
    await expect(
      boundary.operationalTransaction(database as never, "recruiter", "manage:rar", mutate)
    ).resolves.toBe(42);
    expect(authority.calls).toEqual(["scope", "permission", "mutation"]);
    expect(boundary.currentOperationalScope()).toBeUndefined();
  });
  it("denies revoked role under locks even if the request snapshot was authorised", async () => {
    authority.load.mockResolvedValue(scope);
    const tx = {
      select: () => ({
        from: () => ({ where: async () => [{ securityRole: null, disabled: false }] }),
      }),
    };
    const database = { transaction: async (callback: (value: unknown) => unknown) => callback(tx) };
    const mutate = vi.fn();
    expect(typeof boundary.operationalTransaction).toBe("function");
    await expect(
      boundary.withOperationalScope(scope, () =>
        boundary.operationalTransaction(database as never, "recruiter", "manage:rar", mutate)
      )
    ).rejects.toMatchObject({ status: 403 });
    expect(mutate).not.toHaveBeenCalled();
  });
});
