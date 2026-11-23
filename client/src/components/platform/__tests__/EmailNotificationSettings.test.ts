import { afterEach, describe, expect, it, vi } from "vitest";
import { mount, flushPromises, type VueWrapper } from "@vue/test-utils";
import EmailNotificationSettings from "../EmailNotificationSettings.vue";
const slot = { template: "<div><slot/><slot name='title'/></div>" };
const stubs = {
  "v-card": slot,
  "v-card-title": slot,
  "v-card-text": slot,
  "v-card-actions": slot,
  "v-row": slot,
  "v-col": slot,
  "v-table": slot,
  "v-alert": slot,
  "v-chip": slot,
  "v-spacer": true,
  "v-btn": { template: '<button v-bind="$attrs"><slot/></button>' },
  "v-dialog": {
    props: ["modelValue"],
    template: '<section v-if="modelValue" role="dialog"><slot/></section>',
  },
  "v-text-field": {
    props: ["modelValue", "label"],
    template:
      '<input :aria-label="label" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)"/>',
  },
  "v-textarea": {
    props: ["modelValue", "label"],
    template:
      '<textarea :aria-label="label" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)"/>',
  },
  "v-select": {
    props: ["modelValue", "items", "label"],
    template:
      '<select :aria-label="label" :value="modelValue" @change="$emit(\'update:modelValue\', $event.target.value)"><option v-for="item in items" :value="item.value">{{item.title}}</option></select>',
  },
  "v-switch": {
    props: ["modelValue", "label"],
    template:
      '<label>{{label}}<input type="checkbox" :checked="modelValue" @change="$emit(\'update:modelValue\', $event.target.checked)"/></label>',
  },
  "v-file-input": { name: "FileInputStub", template: "<div />" },
  "confirm-dialog": {
    props: ["modelValue", "error", "confirmLabel"],
    template:
      '<section v-if="modelValue" data-confirm><p>{{error}}</p><button @click="$emit(\'confirm\')">{{confirmLabel}}</button></section>',
  },
};
const settings = {
  mode: "disabled",
  timeZone: "Australia/Adelaide",
  nextRuns: { panel_assigned: null },
  events: [
    {
      type: "panel_assigned",
      enabled: false,
      cadence: "immediate",
      time: "09:00",
      weekday: 1,
      includeInDigest: false,
      subject: "Panel work",
      bodyHtml: "<p>{{recipientName}}</p>{{items}}",
      version: 1,
    },
  ],
  template: {
    version: 1,
    brandName: "Nlistly",
    accentColor: "#0057b8",
    headerHtml: "<p>Hello</p>",
    footerHtml: "<p>Footer</p>",
    logo: null,
    digest: { cadence: "weekly", time: "09:00", weekday: 1 },
  },
};
function mockFetch() {
  const fetch = vi.fn(async (url: string, options?: RequestInit) => ({
    ok: true,
    json: async () =>
      options?.method === "PUT"
        ? { ...JSON.parse(String(options.body)), version: 2 }
        : options?.method === "POST"
          ? { subject: "Fictional", html: "<p>Alex Example</p>", text: "Alex Example" }
          : url.endsWith("deliveries")
            ? {
                deliveries: [
                  {
                    id: 1,
                    eventType: "panel_assigned",
                    recipientId: 12,
                    state: "accepted",
                    attempts: 1,
                    updatedAt: "2026-11-01T00:00:00Z",
                  },
                ],
              }
            : structuredClone(settings),
  }));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}
function button(wrapper: VueWrapper, text: string) {
  return wrapper.findAll("button").find((b) => b.text() === text)!;
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function previewResponse(subject: string): Response {
  return {
    ok: true,
    json: async () => ({ subject, html: `<p>${subject}</p>`, text: subject }),
  } as Response;
}
async function pendingPreview() {
  const requests: ReturnType<typeof deferred<Response>>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        const request = deferred<Response>();
        requests.push(request);
        return request.promise;
      }
      return {
        ok: true,
        json: async () =>
          url.endsWith("deliveries")
            ? { deliveries: [] }
            : {
                ...structuredClone(settings),
                events: [
                  ...structuredClone(settings.events),
                  {
                    ...settings.events[0],
                    type: "screen_cvs",
                    cadence: "daily",
                    subject: "Second event",
                  },
                ],
              },
      };
    })
  );
  const wrapper = mount(EmailNotificationSettings, { global: { stubs } });
  await flushPromises();
  await wrapper.get('[data-edit-event="panel_assigned"]').trigger("click");
  await button(wrapper, "Fictional preview").trigger("click");
  return { wrapper, requests };
}
afterEach(() => vi.unstubAllGlobals());
describe("email preview generations", () => {
  it.each(["success", "failure"])(
    "ignores an old template preview %s while the next event preview is pending",
    async (outcome) => {
      const { wrapper, requests } = await pendingPreview();
      await button(wrapper, "Cancel").trigger("click");
      await button(wrapper, "Template, Logo & Digest").trigger("click");
      await button(wrapper, "Fictional preview").trigger("click");
      await button(wrapper, "Cancel").trigger("click");
      await wrapper.get('[data-edit-event="panel_assigned"]').trigger("click");
      await button(wrapper, "Fictional preview").trigger("click");
      if (outcome === "success") requests[1]!.resolve(previewResponse("STALE TEMPLATE"));
      else requests[1]!.reject(new Error("STALE TEMPLATE ERROR"));
      requests[0]!.resolve(previewResponse("STALE FIRST EVENT"));
      await flushPromises();
      expect(wrapper.find("iframe").exists()).toBe(false);
      expect(wrapper.text()).not.toContain("STALE");
      await button(wrapper, "Fictional preview").trigger("click");
      expect(requests).toHaveLength(3);
      requests[2]!.resolve(previewResponse("CURRENT EVENT"));
      await flushPromises();
      expect(wrapper.get("iframe").attributes("srcdoc")).toContain("CURRENT EVENT");
      wrapper.unmount();
    }
  );
  for (const transition of [
    "same event",
    "other event",
    "template",
    "changed draft",
    "draft round trip",
  ]) {
    it.each(["success", "failure"])(
      `ignores stale preview %s after ${transition} and permits the current preview`,
      async (outcome) => {
        const { wrapper, requests } = await pendingPreview();
        if (transition.startsWith("draft") || transition === "changed draft") {
          await wrapper.get('input[aria-label="Subject"]').setValue("Edited draft");
          if (transition === "draft round trip")
            await wrapper.get('input[aria-label="Subject"]').setValue("Panel work");
        } else {
          await button(wrapper, "Cancel").trigger("click");
          if (transition === "template")
            await button(wrapper, "Template, Logo & Digest").trigger("click");
          else
            await wrapper
              .get(
                `[data-edit-event="${transition === "same event" ? "panel_assigned" : "screen_cvs"}"]`
              )
              .trigger("click");
        }
        await button(wrapper, "Fictional preview").trigger("click");
        expect(requests).toHaveLength(2);
        requests[1]!.resolve(previewResponse("CURRENT PREVIEW"));
        await flushPromises();
        if (outcome === "success") requests[0]!.resolve(previewResponse("STALE PREVIEW"));
        else requests[0]!.reject(new Error("STALE FAILURE"));
        await flushPromises();
        expect(wrapper.get("iframe").attributes("srcdoc")).toContain("CURRENT PREVIEW");
        expect(wrapper.text()).not.toContain("STALE");
        wrapper.unmount();
      }
    );
  }
  it.each(["event", "template"])(
    "invalidates a displayed preview when its %s draft changes",
    async (kind) => {
      mockFetch();
      const wrapper = mount(EmailNotificationSettings, { global: { stubs } });
      await flushPromises();
      if (kind === "event")
        await wrapper.get('[data-edit-event="panel_assigned"]').trigger("click");
      else await button(wrapper, "Template, Logo & Digest").trigger("click");
      await button(wrapper, "Fictional preview").trigger("click");
      await flushPromises();
      expect(wrapper.find("iframe").exists()).toBe(true);
      await wrapper
        .get(
          kind === "event"
            ? 'textarea[aria-label="Body HTML"]'
            : 'textarea[aria-label="Header HTML"]'
        )
        .setValue("<p>Changed</p>");
      expect(wrapper.find("iframe").exists()).toBe(false);
      wrapper.unmount();
    }
  );
  it("keeps a current preview error in its editor and allows cancel", async () => {
    const { wrapper, requests } = await pendingPreview();
    requests[0]!.reject(new Error("Current preview failed"));
    await flushPromises();
    expect(wrapper.get('[role="dialog"]').text()).toContain("Current preview failed");
    await button(wrapper, "Cancel").trigger("click");
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    wrapper.unmount();
  });
});
describe("email save generations", () => {
  for (const transition of ["other event", "template", "changed draft"]) {
    it.each(["success", "failure"])(
      `does not let a delayed save %s close or poison a ${transition} editor`,
      async (outcome) => {
        const request = deferred<Response>();
        const fetch = vi.fn(async (url: string, init?: RequestInit) =>
          init?.method === "PUT"
            ? request.promise
            : {
                ok: true,
                json: async () =>
                  url.endsWith("deliveries")
                    ? { deliveries: [] }
                    : {
                        ...structuredClone(settings),
                        events: [
                          ...structuredClone(settings.events),
                          {
                            ...settings.events[0],
                            type: "screen_cvs",
                            cadence: "daily",
                            subject: "Second event",
                          },
                        ],
                      },
              }
        );
        vi.stubGlobal("fetch", fetch);
        const wrapper = mount(EmailNotificationSettings, { global: { stubs } });
        await flushPromises();
        await wrapper.get('[data-edit-event="panel_assigned"]').trigger("click");
        await button(wrapper, "Save event").trigger("click");
        await wrapper.get("[data-confirm] button").trigger("click");
        if (transition === "other event")
          await wrapper.get('[data-edit-event="screen_cvs"]').trigger("click");
        else if (transition === "template")
          await button(wrapper, "Template, Logo & Digest").trigger("click");
        else await wrapper.get('input[aria-label="Subject"]').setValue("New unsaved draft");
        if (outcome === "success")
          request.resolve({
            ok: true,
            json: async () => ({ ...settings.events[0], version: 2 }),
          } as Response);
        else request.reject(new Error("STALE SAVE FAILURE"));
        await flushPromises();
        expect(wrapper.find('[role="dialog"]').exists()).toBe(true);
        expect(wrapper.find("[data-confirm]").exists()).toBe(false);
        expect(wrapper.text()).not.toContain("STALE SAVE FAILURE");
        expect(
          wrapper.get(
            transition === "template"
              ? 'input[aria-label="Brand name"]'
              : 'input[aria-label="Subject"]'
          ).element
        ).toHaveProperty(
          "value",
          transition === "template"
            ? "Nlistly"
            : transition === "other event"
              ? "Second event"
              : "New unsaved draft"
        );
        const write = fetch.mock.calls.find(([, init]) => init?.method === "PUT")!;
        expect(write[0]).toBe("/api/admin/email/events/panel_assigned");
        expect(JSON.parse(String(write[1]!.body))).toEqual(settings.events[0]);
        wrapper.unmount();
      }
    );
  }
});
describe("email logo read generations", () => {
  async function editor() {
    class DelayedReader {
      result = "";
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor() {
        readers.push(this);
      }
      readAsDataURL(_file: File) {}
      finish(base64: string) {
        this.result = `data:image/png;base64,${base64}`;
        this.onload?.();
      }
    }
    const readers: DelayedReader[] = [];
    vi.stubGlobal("FileReader", DelayedReader);
    const fetch = mockFetch();
    const wrapper = mount(EmailNotificationSettings, { global: { stubs } });
    await flushPromises();
    await button(wrapper, "Template, Logo & Digest").trigger("click");
    function choose(value: File | null = new File(["fixture"], "logo.png", { type: "image/png" })) {
      wrapper.getComponent({ name: "FileInputStub" }).vm.$emit("update:modelValue", value);
    }
    return { wrapper, readers, choose, fetch };
  }
  it.each(["success", "failure"])(
    "ignores delayed logo %s after cancel/reopen of the template",
    async (outcome) => {
      const { wrapper, readers, choose } = await editor();
      choose();
      await button(wrapper, "Cancel").trigger("click");
      await button(wrapper, "Template, Logo & Digest").trigger("click");
      if (outcome === "success") readers[0]!.finish("OLD");
      else readers[0]!.onerror?.();
      await flushPromises();
      expect(wrapper.find('input[aria-label="Logo alternative text"]').exists()).toBe(false);
      expect(wrapper.text()).not.toContain("Unable to read logo.");
      wrapper.unmount();
    }
  );
  it("keeps only the newest file selection and sends its canonical logo bytes", async () => {
    const { wrapper, readers, choose, fetch } = await editor();
    choose();
    choose();
    readers[1]!.finish("CURRENT");
    await flushPromises();
    await wrapper.get('input[aria-label="Logo alternative text"]').setValue("Current logo");
    readers[0]!.finish("OLD");
    await flushPromises();
    expect(wrapper.get('input[aria-label="Logo alternative text"]').element).toHaveProperty(
      "value",
      "Current logo"
    );
    await button(wrapper, "Save template & digest").trigger("click");
    await wrapper.get("[data-confirm] button").trigger("click");
    await flushPromises();
    const saved = fetch.mock.calls.find(([, init]) => init?.method === "PUT");
    expect(JSON.parse(String(saved![1]!.body))).toMatchObject({
      version: 1,
      logo: { mime: "image/png", base64: "CURRENT", alt: "Current logo" },
    });
    wrapper.unmount();
  });
  it("ignores a pending file after clearing the file selection", async () => {
    const { wrapper, readers, choose } = await editor();
    choose();
    choose(null);
    readers[0]!.finish("OLD");
    await flushPromises();
    expect(wrapper.find('input[aria-label="Logo alternative text"]').exists()).toBe(false);
    wrapper.unmount();
  });
  it("does not restore a removed logo when a pending replacement finishes", async () => {
    const { wrapper, readers, choose } = await editor();
    choose();
    readers[0]!.finish("FIRST");
    await flushPromises();
    choose();
    await button(wrapper, "Remove logo").trigger("click");
    readers[1]!.finish("REMOVED");
    await flushPromises();
    expect(wrapper.find('input[aria-label="Logo alternative text"]').exists()).toBe(false);
    wrapper.unmount();
  });
});
describe("Email notification administration", () => {
  it("shows the global zone, disabled-by-default mode, compact event controls and acceptance not delivery", async () => {
    mockFetch();
    const wrapper = mount(EmailNotificationSettings, { global: { stubs } });
    await flushPromises();
    expect(wrapper.text()).toContain("Australia/Adelaide");
    expect(wrapper.text()).toContain("disabled");
    expect(wrapper.text()).toContain("accepted");
    expect(wrapper.findAll("tbody tr").at(-1)!.findAll("td")[2]!.text()).toBe("accepted");
    expect(wrapper.text()).not.toContain("delivered");
    expect(wrapper.findAll("button").some((b) => b.text() === "Refresh")).toBe(false);
    await wrapper.get('[data-edit-event="panel_assigned"]').trigger("click");
    expect(wrapper.find('select[aria-label="Time zone"]').exists()).toBe(false);
    expect(wrapper.text()).toContain("{{recipientName}}");
    const variables = wrapper.get('[role="dialog"] code');
    expect(variables.element.parentElement!.textContent!.replace(/\s+/g, " ").trim()).toBe(
      `Supported variables: ${variables.text()}. Values are escaped; only safe HTML and HTTPS links are retained. No private notes or assessment narratives.`
    );
    await wrapper.get("[data-preview]").trigger("click");
    await flushPromises();
    expect(wrapper.get("iframe").attributes("sandbox")).toBe("");
    expect(wrapper.get("iframe").attributes("srcdoc")).toContain("Alex Example");
  });
  it("edits global branding and the digest schedule without any transport credential controls", async () => {
    const fetch = mockFetch();
    const wrapper = mount(EmailNotificationSettings, { global: { stubs } });
    await flushPromises();
    await wrapper
      .findAll("button")
      .find((b) => b.text() === "Template, Logo & Digest")!
      .trigger("click");
    await wrapper.get('input[aria-label="Brand name"]').setValue("Fictional Organisation");
    await wrapper.get('textarea[aria-label="Header HTML"]').setValue("<p>{{brandName}}</p>");
    expect(wrapper.find('select[aria-label="Digest cadence"]').exists()).toBe(true);
    expect(wrapper.find('input[aria-label="Digest send time"]').exists()).toBe(true);
    expect(wrapper.find('input[type="password"]').exists()).toBe(false);
    await wrapper
      .findAll("button")
      .find((b) => b.text() === "Fictional preview")!
      .trigger("click");
    await flushPromises();
    const call = fetch.mock.calls.find((c) => c[1]?.method === "POST");
    expect(JSON.parse(String(call![1]!.body))).toMatchObject({
      type: "panel_assigned",
      template: {
        brandName: "Fictional Organisation",
        version: 1,
        digest: { cadence: "weekly", time: "09:00", weekday: 1 },
      },
    });
    await wrapper
      .findAll("button")
      .find((b) => b.text() === "Save template & digest")!
      .trigger("click");
    await wrapper.get("[data-confirm] button").trigger("click");
    await flushPromises();
    expect(
      fetch.mock.calls.some((c) => c[0] === "/api/admin/email/template" && c[1]?.method === "PUT")
    ).toBe(true);
  });
  it("uses shared confirmation, preserves the version, and keeps conflicts inside that dialog", async () => {
    const fetch = mockFetch();
    const wrapper = mount(EmailNotificationSettings, { global: { stubs } });
    await flushPromises();
    await wrapper.get('[data-edit-event="panel_assigned"]').trigger("click");
    await wrapper.get('input[aria-label="Subject"]').setValue("Updated subject");
    await wrapper.get("[data-save-event]").trigger("click");
    expect(wrapper.find("[data-confirm]").exists()).toBe(true);
    fetch.mockImplementationOnce(async () => ({
      ok: false,
      json: async () => ({ error: "Settings changed. Reload before saving." }),
    }));
    await wrapper.get("[data-confirm] button").trigger("click");
    await flushPromises();
    expect(wrapper.get("[data-confirm]").text()).toContain("Settings changed");
    const call = fetch.mock.calls.find((c) => c[1]?.method === "PUT");
    expect(JSON.parse(String(call![1]!.body))).toMatchObject({
      version: 1,
      subject: "Updated subject",
    });
  });
});
