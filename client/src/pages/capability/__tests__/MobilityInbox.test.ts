import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises } from "@vue/test-utils";
import MobilityInbox from "../MobilityInbox.vue";
import { clearSession } from "@/composables/platform/useCurrentUser";
import { context, mountPage, press, response, session, writes } from "./helpers";
import { interest } from "./mobilityFixtures";
afterEach(() => {
  clearSession();
  vi.unstubAllGlobals();
});
describe("MobilityInbox", () => {
  it("filters the permitted inbox locally and restores the full list with clear filters", async () => {
    const rows = [
      interest(),
      interest({
        id: 71,
        state: "closed",
        subject: { id: 9, firstName: "Riley", lastName: "West" },
      }),
    ];
    const { wrapper, fetchMock } = await mountPage(MobilityInbox, {
      actor: { ...context, mobilityCoordinator: true },
      fetch: () => response(rows),
    });
    await wrapper.get('[aria-label="Search interests"]').setValue("rIlEy");
    expect(wrapper.text()).toContain("Showing 1 of 2");
    expect(wrapper.text()).not.toContain("Ada One");
    await press(wrapper, "Clear filters");
    expect(wrapper.text()).toContain("Showing 2 of 2");
    expect(wrapper.text()).toContain("Ada One");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });
  it("allows a plain empty note but blocks overlong notes and terminal commands", async () => {
    let row = interest();
    const { wrapper, fetchMock } = await mountPage(MobilityInbox, {
      actor: { ...context, mobilityCoordinator: true },
      fetch: (_url, init) => {
        if (init?.method === "POST") {
          row = interest({ state: "acknowledged", version: 2, coordinatorNote: "" });
          return response(row);
        }
        return response([row]);
      },
    });
    await press(wrapper, "Acknowledge");
    await wrapper.get('input[aria-label="Coordinator note"]').setValue("x".repeat(4001));
    expect(
      wrapper
        .findAll("button")
        .find((b) => b.text() === "Confirm acknowledge")
        ?.attributes("disabled")
    ).toBeDefined();
    await wrapper.get('input[aria-label="Coordinator note"]').setValue("");
    await press(wrapper, "Confirm acknowledge");
    expect(writes(fetchMock)[0]?.body).toEqual({ note: "", version: 1 });
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    wrapper.unmount();
    const terminal = await mountPage(MobilityInbox, {
      actor: { ...context, mobilityCoordinator: true },
      fetch: () =>
        response([interest({ state: "closed" }), interest({ id: 71, state: "withdrawn" })]),
    });
    expect(
      terminal.wrapper
        .findAll("button")
        .some((b) => ["Acknowledge", "Close interest"].includes(b.text()))
    ).toBe(false);
    terminal.wrapper.unmount();
  });
  it("retains a failed note and requires explicit comparison before adopting a changed command version", async () => {
    let row = interest(),
      stale = true;
    const { wrapper, fetchMock } = await mountPage(MobilityInbox, {
      actor: { ...context, mobilityCoordinator: true },
      fetch: (url, init) => {
        if (init?.method === "POST") {
          if (stale) {
            row = interest({ version: 4, coordinatorNote: "Other coordinator update" });
            return response({ error: "Interest changed", code: "stale_version" }, 409);
          }
          row = { ...row, state: "closed", version: 5, coordinatorNote: "Retained note" };
          return response(row);
        }
        return response([row]);
      },
    });
    await press(wrapper, "Close interest");
    await wrapper.get('input[aria-label="Coordinator note"]').setValue("Retained note");
    await press(wrapper, "Confirm close");
    expect(wrapper.get('[role="dialog"]').text()).toContain("Refresh and compare");
    await press(wrapper, "Refresh and compare command");
    expect(wrapper.get('[role="dialog"]').text()).toContain(
      "Refreshed status: Submitted · Version 4"
    );
    expect(wrapper.get('input[aria-label="Coordinator note"]').element).toHaveProperty(
      "value",
      "Retained note"
    );
    expect(
      wrapper
        .findAll("button")
        .find((b) => b.text() === "Confirm close")
        ?.attributes("disabled")
    ).toBeDefined();
    await press(wrapper, "Use refreshed command version");
    stale = false;
    await press(wrapper, "Confirm close");
    expect(writes(fetchMock).map((w) => w.body.version)).toEqual([1, 4]);
    wrapper.unmount();
  });
  it("clears revoked private rows and context while preserving the unsaved note on 403 or 404", async () => {
    for (const status of [403, 404]) {
      let revoked = false;
      const { wrapper, capability } = await mountPage(MobilityInbox, {
        actor: { ...context, mobilityCoordinator: true },
        fetch: () =>
          revoked
            ? response({ error: "Appointment revoked", code: "not_found" }, status)
            : response([interest()]),
      });
      await press(wrapper, "Acknowledge");
      await wrapper.get('input[aria-label="Coordinator note"]').setValue("Keep this unsaved note");
      revoked = true;
      await press(wrapper, "Refresh inbox");
      expect(wrapper.text()).not.toContain("Ada One");
      expect(wrapper.text()).not.toContain("Learn cross-team delivery");
      expect(wrapper.get('input[aria-label="Coordinator note"]').element).toHaveProperty(
        "value",
        "Keep this unsaved note"
      );
      expect(
        wrapper
          .findAll("button")
          .find((b) => b.text() === "Confirm acknowledge")
          ?.attributes("disabled")
      ).toBeDefined();
      capability.error.value = "Context refresh failed";
      await flushPromises();
      expect(
        wrapper.get('input[aria-label="Coordinator note"]').attributes("disabled")
      ).toBeDefined();
      wrapper.unmount();
    }
  });
  it("clears a record and its fetched note when it leaves a still-appointed coordinator's inbox", async () => {
    let rows = [interest({ coordinatorNote: "Earlier private note" })];
    const { wrapper, fetchMock } = await mountPage(MobilityInbox, {
      actor: { ...context, mobilityCoordinator: true },
      fetch: () => response(rows),
    });
    await press(wrapper, "Acknowledge");
    rows = [];
    await press(wrapper, "Refresh inbox");
    expect(wrapper.text()).not.toContain("Ada One");
    expect(wrapper.get('input[aria-label="Coordinator note"]').element).toHaveProperty("value", "");
    expect(
      wrapper.findAll("button").find((button) => button.text() === "Confirm acknowledge")?.element
        .disabled
    ).toBe(true);
    expect(writes(fetchMock)).toEqual([]);
    wrapper.unmount();
  });
  it("discards a previous employee's open command and unsaved note on session replacement", async () => {
    const { wrapper, fetchMock } = await mountPage(MobilityInbox, {
      actor: { ...context, mobilityCoordinator: true },
      fetch: () => response([interest()]),
    });
    await press(wrapper, "Acknowledge");
    await wrapper.get('input[aria-label="Coordinator note"]').setValue("Employee one draft");
    session(99, "user");
    await flushPromises();
    expect(wrapper.text()).not.toContain("Ada One");
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    expect(writes(fetchMock)).toEqual([]);
    wrapper.unmount();
  });
  it("retries only a read after a successful coordinator command and failed refresh", async () => {
    let saved = false,
      fail = true;
    const { wrapper, fetchMock } = await mountPage(MobilityInbox, {
      actor: { ...context, mobilityCoordinator: true },
      fetch: (_url, init) => {
        if (init?.method === "POST") {
          saved = true;
          return response(interest({ state: "acknowledged", version: 2 }));
        }
        return saved && fail
          ? response({ error: "Read failed", code: "failed" }, 500)
          : response([
              interest({ state: saved ? "acknowledged" : "submitted", version: saved ? 2 : 1 }),
            ]);
      },
    });
    await press(wrapper, "Acknowledge");
    await press(wrapper, "Confirm acknowledge");
    expect(wrapper.get('[role="dialog"]').text()).toContain("Command saved");
    fail = false;
    await press(wrapper, "Retry command read");
    expect(writes(fetchMock)).toHaveLength(1);
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    wrapper.unmount();
  });
  it("limits acknowledgement and closure to appointed coordinators", async () => {
    const denied = await mountPage(MobilityInbox, { sessionRole: "admin" });
    expect(denied.fetchMock).not.toHaveBeenCalled();
    denied.wrapper.unmount();
    let row = interest();
    const { wrapper, fetchMock } = await mountPage(MobilityInbox, {
      actor: { ...context, mobilityCoordinator: true },
      fetch: (url, init) => {
        if (init?.method === "POST") {
          row = {
            ...row,
            state: url.endsWith("acknowledge") ? "acknowledged" : "closed",
            version: row.version + 1,
            coordinatorNote: "Discuss pathways",
          };
          return response(row);
        }
        return response([row]);
      },
    });
    await press(wrapper, "Acknowledge");
    await wrapper.get('input[aria-label="Coordinator note"]').setValue("Discuss pathways");
    await press(wrapper, "Confirm acknowledge");
    expect(writes(fetchMock)[0]).toEqual({
      url: "/api/capability/mobility/interests/70/acknowledge",
      method: "POST",
      body: { note: "Discuss pathways", version: 1 },
    });
    expect(wrapper.text()).toContain("Acknowledged");
    expect(wrapper.findAll("button").some((b) => b.text() === "Acknowledge")).toBe(false);
    await press(wrapper, "Close interest");
    await press(wrapper, "Confirm close");
    expect(writes(fetchMock)[1]).toEqual({
      url: "/api/capability/mobility/interests/70/close",
      method: "POST",
      body: { note: "Discuss pathways", version: 2 },
    });
    expect(wrapper.text()).toContain("Closed");
    expect(wrapper.findAll("button").some((b) => b.text() === "Close interest")).toBe(false);
    expect(
      fetchMock.mock.calls
        .filter((c) => c[1]?.method === "GET")
        .every((c) => c[0] === "/api/capability/mobility/interests?scope=inbox")
    ).toBe(true);
    expect(wrapper.findAll('[to*="reviews"], [to*="employees"]')).toHaveLength(0);
    wrapper.unmount();
  });
});
