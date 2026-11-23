import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises } from "@vue/test-utils";
import Governance from "@/components/capability/CapabilityGovernance.vue";
import { clearSession } from "@/composables/platform/useCurrentUser";
import {
  catalogue,
  context,
  mountPage,
  press,
  response,
  writes,
} from "@/pages/capability/__tests__/helpers";
const exception = {
  id: 80,
  employeeId: 2,
  startingRoleId: null,
  startingRoleRevision: 3,
  targetRoleId: 9,
  requiredCompetencyId: 10,
  requiredCompetencyRevision: 4,
  requestedByEmployeeId: 6,
  requestedByName: "manager",
  requestReason: "Cover rotation",
  state: "pending",
  decidedByEmployeeId: null,
  decidedByName: null,
  decisionReason: null,
  approvedAt: null,
  consumedAt: null,
  createdAt: "2026-11-01",
  updatedAt: "2026-11-01",
  version: 7,
};
const directory = [
  {
    id: 2,
    firstName: "Subject",
    lastName: "Two",
    team: null,
    role: null,
    awards: [
      {
        id: 90,
        competencyId: 10,
        competencyName: "Engineer",
        disciplineId: 5,
        disciplineName: "Software",
        primary: true,
        version: 6,
      },
      {
        id: 91,
        competencyId: 12,
        competencyName: "Other qualification",
        disciplineId: 6,
        disciplineName: "Other discipline",
        primary: false,
        version: 1,
      },
    ],
  },
];
afterEach(() => {
  clearSession();
  vi.unstubAllGlobals();
});
describe("Lead governance without private historical access", () => {
  it.each([false, true])(
    "unions awards by ID across permitted response groups (reverse=%s)",
    async (reverse) => {
      const first = directory[0]!;
      const second = { ...first.awards[1]!, disciplineId: 6 };
      const groups = [
        [{ ...first, awards: [first.awards[0]!] }],
        [{ ...first, awards: [first.awards[0]!, second] }],
      ];
      if (reverse) groups.reverse();
      const { wrapper } = await mountPage(Governance, {
        actor: { ...context, disciplineIds: [5, 6] },
        fetch: (url) =>
          response(
            url.endsWith("/catalogue")
              ? catalogue
              : url.endsWith("/directory")
                ? [{ ...first, awards: [first.awards[0]!] }]
                : url.includes("/disciplines/5/")
                  ? groups[0]
                  : url.includes("/disciplines/6/")
                    ? groups[1]
                    : []
          ),
      });
      expect(
        wrapper.findAll("button").filter((b) => b.text() === "Revoke qualification")
      ).toHaveLength(2);
      expect(wrapper.text()).toContain("Other qualification");
      wrapper.unmount();
    }
  );
  it("discovers inactive subjects through lead-only public award metadata, not a private review lookup", async () => {
    const { wrapper, fetchMock } = await mountPage(Governance, {
      actor: { ...context, disciplineIds: [5] },
      fetch: (url) =>
        response(url.endsWith("/catalogue") ? catalogue : url.endsWith("/awards") ? directory : []),
    });
    expect(wrapper.text()).toContain("Subject Two");
    expect(wrapper.text()).toContain("Revoke qualification");
    expect(fetchMock.mock.calls.some((c) => c[0] === "/api/capability/disciplines/5/awards")).toBe(
      true
    );
    wrapper.unmount();
  });
  it("lets a baseline discipline lead decide scoped exception metadata without employee management", async () => {
    const { wrapper, fetchMock } = await mountPage(Governance, {
      actor: { ...context, disciplineIds: [5] },
      fetch: (url, init) =>
        response(
          url.endsWith("/catalogue")
            ? {
                ...catalogue,
                roles: [{ id: 9, name: "Target", title: "Target role", competencyId: 10 }],
              }
            : url.endsWith("/directory") || url.endsWith("/awards")
              ? directory
              : init?.method === "POST"
                ? { ...exception, state: "approved", version: 8 }
                : [exception]
        ),
    });
    expect(wrapper.text()).toContain("Cover rotation");
    await press(wrapper, "Decide exception");
    await press(wrapper, "Approve exception");
    expect(writes(fetchMock)).toEqual([]);
    await wrapper.find('input[aria-label="Decision reason"]').setValue("Explicit scoped decision");
    await press(wrapper, "Approve exception");
    expect(writes(fetchMock)).toEqual([
      {
        url: "/api/capability/assignment-exceptions/80/decision",
        method: "POST",
        body: { decision: "approve", reason: "Explicit scoped decision", version: 7 },
      },
    ]);
    expect(
      fetchMock.mock.calls.some((c) => /\/employees|\/reviews|assessment/.test(String(c[0])))
    ).toBe(false);
    wrapper.unmount();
  });
  it("revokes a public primary award with a reason version and cross-discipline active replacement", async () => {
    let revoked = false;
    const { wrapper, fetchMock } = await mountPage(Governance, {
      actor: { ...context, disciplineIds: [5] },
      fetch: (url, init) => {
        if (url.includes("/revocation-context"))
          return response({
            awardId: 90,
            version: 6,
            primary: true,
            replacements: [
              { id: 91, competencyName: "Other qualification", disciplineName: "Other discipline" },
            ],
          });
        if (init?.method === "POST") {
          revoked = true;
          return response({ primaryCompetencyId: 12, activeAwards: [], award: { id: 90 } });
        }
        return response(
          url.endsWith("/catalogue")
            ? catalogue
            : url.endsWith("/directory") || url.endsWith("/awards")
              ? revoked
                ? [{ ...directory[0], awards: [{ ...directory[0]!.awards[1], primary: true }] }]
                : directory
              : []
        );
      },
    });
    await press(wrapper, "Revoke qualification");
    await wrapper
      .find('input[aria-label="Revocation reason"]')
      .setValue("Recognition withdrawn after review");
    await press(wrapper, "Revoke");
    expect(writes(fetchMock)).toEqual([]);
    expect(wrapper.text()).toContain("Select another remaining active qualification");
    await wrapper.find('select[aria-label="Replacement primary qualification"]').setValue("0");
    await press(wrapper, "Revoke");
    await press(wrapper, "Confirm revocation");
    expect(writes(fetchMock)).toEqual([
      {
        url: "/api/capability/awards/90/revoke",
        method: "POST",
        body: { reason: "Recognition withdrawn after review", replacementAwardId: 91, version: 6 },
      },
    ]);
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("/reviews/"))).toBe(false);
    wrapper.unmount();
  });
  it("loads cross-discipline replacements on demand outside directory scope and retains reason on lookup failure", async () => {
    let fail = true;
    const { wrapper, fetchMock } = await mountPage(Governance, {
      actor: { ...context, disciplineIds: [5] },
      fetch: (url) => {
        if (url.includes("/revocation-context"))
          return fail
            ? response({ error: "Context unavailable" }, 500)
            : response({
                awardId: 90,
                version: 6,
                primary: true,
                replacements: [
                  { id: 91, competencyName: "Outside qualification", disciplineName: "Systems" },
                ],
              });
        return response(
          url.endsWith("/catalogue")
            ? catalogue
            : url.endsWith("/awards")
              ? [{ ...directory[0], awards: [directory[0]!.awards[0]] }]
              : []
        );
      },
    });
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("revocation-context"))).toBe(
      false
    );
    await press(wrapper, "Revoke qualification");
    await wrapper.find('input[aria-label="Revocation reason"]').setValue("Keep my explanation");
    expect(wrapper.text()).toContain("Context unavailable");
    expect(wrapper.text()).not.toContain("the primary pointer will be cleared");
    expect(
      wrapper
        .findAll("button")
        .find((b) => b.text() === "Revoke")
        ?.attributes("disabled")
    ).toBeDefined();
    fail = false;
    await press(wrapper, "Retry replacement context");
    expect(wrapper.find('input[aria-label="Revocation reason"]').element).toHaveProperty(
      "value",
      "Keep my explanation"
    );
    expect(wrapper.find('select[aria-label="Replacement primary qualification"]').text()).toContain(
      "Outside qualification"
    );
    expect(
      fetchMock.mock.calls.filter((c) =>
        String(c[0]).includes("/awards/90/revocation-context?version=6")
      )
    ).toHaveLength(2);
    expect(writes(fetchMock)).toEqual([]);
    wrapper.unmount();
  });
  it("ignores replacement context from a previously closed award dialog", async () => {
    let finish!: (value: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const { wrapper } = await mountPage(Governance, {
      actor: { ...context, disciplineIds: [5, 6] },
      fetch: (url) =>
        url.includes("/awards/90/revocation-context")
          ? pending
          : response(
              url.includes("/awards/91/revocation-context")
                ? { awardId: 91, version: 1, primary: false, replacements: [] }
                : url.endsWith("/catalogue")
                  ? catalogue
                  : url.endsWith("/directory")
                    ? directory
                    : []
            ),
    });
    await press(wrapper, "Revoke qualification");
    expect(wrapper.text()).toContain("Loading replacement context");
    await press(wrapper, "Cancel");
    await wrapper
      .findAll("button")
      .filter((b) => b.text() === "Revoke qualification")[1]!
      .trigger("click");
    await flushPromises();
    finish(
      response({
        awardId: 90,
        version: 6,
        primary: true,
        replacements: [{ id: 999, competencyName: "STALE_REPLACEMENT", disciplineName: "Stale" }],
      })
    );
    await flushPromises();
    expect(wrapper.text()).not.toContain("STALE_REPLACEMENT");
    expect(wrapper.find('select[aria-label="Replacement primary qualification"]').exists()).toBe(
      false
    );
    wrapper.unmount();
  });
  it("does not discover or offer discipline commands without a current lead appointment", async () => {
    const { wrapper, fetchMock } = await mountPage(Governance);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(wrapper.findAll("button")).toHaveLength(0);
    wrapper.unmount();
  });
});
