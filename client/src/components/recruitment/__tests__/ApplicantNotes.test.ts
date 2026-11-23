import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import type { ApplicantNote } from "@nlistly/shared";
import ApplicantNotes from "@/components/recruitment/ApplicantNotes.vue";
import { clearSession } from "@/composables/platform/useCurrentUser";

const SLOT_STUB = { template: "<div><slot /></div>" };
const BUTTON_STUB = { template: '<button v-bind="$attrs"><slot /></button>' };
const TEXTAREA_STUB = {
  props: ["modelValue"],
  emits: ["update:modelValue"],
  template:
    '<textarea v-bind="$attrs" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
};

function mountNotes(applicantId = 3) {
  return mount(ApplicantNotes, {
    props: { applicantId },
    global: {
      stubs: {
        "v-textarea": TEXTAREA_STUB,
        "v-btn": BUTTON_STUB,
        "v-dialog": { template: '<div v-if="$attrs.modelValue"><slot /></div>' },
        "v-card": SLOT_STUB,
        "v-card-title": SLOT_STUB,
        "v-card-text": SLOT_STUB,
        "v-card-actions": SLOT_STUB,
        "v-alert": SLOT_STUB,
        "v-spacer": { template: "<span />" },
      },
    },
  });
}

const me = {
  username: "jdoe",
  displayName: "Jane Doe",
  role: "recruiter",
  employeeId: 1,
  firstName: "Jane",
  lastName: "Doe",
  preferredScheme: "corporate",
  preferredMode: "system",
};

const note = (over: Partial<ApplicantNote> = {}): ApplicantNote => ({
  id: 1,
  applicantId: 3,
  body: "Strong CV - worth a technical round.",
  employeeId: 1,
  authorName: "Jane Doe",
  createdAt: new Date().toISOString(),
  editedAt: null,
  ...over,
});

function reply(status: number, body: unknown) {
  return { ok: status < 400, status, json: async () => body };
}

function scriptedFetch(handlers: {
  list?: unknown;
  listStatus?: number;
  post?: (init: RequestInit) => { status: number; body: unknown };
  patch?: (init: RequestInit) => { status: number; body: unknown };
  delete?: () => { status: number; body?: unknown };
}) {
  return vi.fn(async (url: string, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    if (String(url) === "/api/auth/me") return reply(200, me);
    if (method === "GET") return reply(handlers.listStatus ?? 200, handlers.list ?? []);
    if (method === "POST") {
      const result = handlers.post!(init!);
      return reply(result.status, result.body);
    }
    if (method === "PATCH") {
      const result = handlers.patch!(init!);
      return reply(result.status, result.body);
    }
    const result = handlers.delete!();
    return reply(result.status, result.body ?? {});
  });
}

const bodyOf = (init: RequestInit | undefined) =>
  JSON.parse(String(init?.body)) as { body: string };

const confirmButton = (wrapper: ReturnType<typeof mountNotes>) =>
  wrapper.findAll("button").find((button) => button.text() === "Delete")!;

beforeEach(() => {
  clearSession();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

describe("ApplicantNotes stale applicant reads", () => {
  it.each(["success", "http-error", "network-error"])(
    "ignores an old GET %s after the new applicant loads",
    async (outcome) => {
      const old = deferred<ReturnType<typeof reply>>();
      vi.stubGlobal(
        "fetch",
        vi.fn((url: string) => {
          if (url === "/api/auth/me") return Promise.resolve(reply(200, me));
          if (url === "/api/applicants/3/notes") return old.promise;
          return Promise.resolve(
            reply(200, [note({ id: 9, applicantId: 9, body: "New applicant only" })])
          );
        })
      );
      const wrapper = mountNotes();
      await flushPromises();
      await wrapper.setProps({ applicantId: 9 });
      await flushPromises();
      if (outcome === "network-error") old.reject(new Error("Old request failed"));
      else
        old.resolve(
          reply(
            outcome === "success" ? 200 : 500,
            outcome === "success" ? [note()] : { error: "Old request failed" }
          )
        );
      await flushPromises();
      expect(wrapper.findAll(".note-text").map((entry) => entry.text())).toEqual([
        "New applicant only",
      ]);
      expect(wrapper.text()).not.toContain("Old request failed");
    }
  );

  it("keeps the new applicant loading while an old JSON body finishes", async () => {
    const oldBody = deferred<unknown>();
    const current = deferred<ReturnType<typeof reply>>();
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        if (url === "/api/auth/me") return Promise.resolve(reply(200, me));
        if (url === "/api/applicants/3/notes")
          return Promise.resolve({ ok: true, status: 200, json: () => oldBody.promise });
        return current.promise;
      })
    );
    const wrapper = mountNotes();
    await flushPromises();
    await wrapper.setProps({ applicantId: 9 });
    oldBody.resolve([note()]);
    await flushPromises();
    expect(wrapper.find('[data-test="notes-hint"]').text()).toBe("Loading…");
    expect(wrapper.findAll(".note")).toHaveLength(0);
    current.resolve(reply(200, []));
    await flushPromises();
  });

  it("does not revive a request when switching A to B and back to A", async () => {
    const old = deferred<ReturnType<typeof reply>>();
    let first = true;
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        if (url === "/api/auth/me") return Promise.resolve(reply(200, me));
        if (url === "/api/applicants/3/notes" && first) {
          first = false;
          return old.promise;
        }
        return Promise.resolve(reply(200, [note({ body: "Fresh visit" })]));
      })
    );
    const wrapper = mountNotes();
    await flushPromises();
    await wrapper.setProps({ applicantId: 9 });
    await wrapper.setProps({ applicantId: 3 });
    await flushPromises();
    old.resolve(reply(200, [note({ body: "Stale visit" })]));
    await flushPromises();
    expect(wrapper.find(".note-text").text()).toBe("Fresh visit");
  });
});

describe("ApplicantNotes stale sends", () => {
  it.each(["success", "http-error", "network-error"])(
    "does not apply an old POST %s to the new thread or draft",
    async (outcome) => {
      const old = deferred<ReturnType<typeof reply>>();
      vi.stubGlobal(
        "fetch",
        vi.fn((url: string, init?: RequestInit) => {
          if (url === "/api/auth/me") return Promise.resolve(reply(200, me));
          if (init?.method === "POST") return old.promise;
          return Promise.resolve(reply(200, []));
        })
      );
      const wrapper = mountNotes();
      await flushPromises();
      await wrapper.find('[data-test="notes-composer"] textarea').setValue("Applicant A draft");
      await wrapper.find('[data-test="notes-composer"]').trigger("keydown.enter");
      await wrapper.setProps({ applicantId: 9 });
      await flushPromises();
      await wrapper.find('[data-test="notes-composer"] textarea').setValue("Applicant B draft");
      if (outcome === "network-error") old.reject(new Error("Old send failed"));
      else
        old.resolve(
          reply(
            outcome === "success" ? 201 : 500,
            outcome === "success"
              ? note({ body: "Applicant A draft" })
              : { error: "Old send failed" }
          )
        );
      await flushPromises();
      expect(wrapper.findAll(".note")).toHaveLength(0);
      expect(wrapper.find('[data-test="notes-composer"] textarea').element).toHaveProperty(
        "value",
        "Applicant B draft"
      );
      expect(wrapper.text()).not.toContain("Old send failed");
      expect(wrapper.text()).not.toContain("Unable to add the note.");
    }
  );

  it("lets B send immediately and does not release B's pending send when A finishes", async () => {
    const old = deferred<ReturnType<typeof reply>>();
    const current = deferred<ReturnType<typeof reply>>();
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (url === "/api/auth/me") return Promise.resolve(reply(200, me));
      if (init?.method === "POST") return url.includes("/3/") ? old.promise : current.promise;
      return Promise.resolve(reply(200, []));
    });
    vi.stubGlobal("fetch", fetchMock);
    const wrapper = mountNotes();
    await flushPromises();
    await wrapper.find('[data-test="notes-composer"] textarea').setValue("A");
    await wrapper.find('[data-test="notes-composer"]').trigger("keydown.enter");
    await wrapper.setProps({ applicantId: 9 });
    await flushPromises();
    expect(
      wrapper.find('[data-test="notes-composer"] textarea').attributes("disabled")
    ).toBeUndefined();
    await wrapper.find('[data-test="notes-composer"] textarea').setValue("B");
    await wrapper.find('[data-test="notes-composer"]').trigger("keydown.enter");
    old.resolve(reply(201, note({ body: "A" })));
    await flushPromises();
    expect(
      wrapper.find('[data-test="notes-composer"] textarea').attributes("disabled")
    ).toBeDefined();
    expect(wrapper.find('[data-test="notes-composer"] textarea').element).toHaveProperty(
      "value",
      "B"
    );
    expect(
      fetchMock.mock.calls.filter(([, init]) => init?.method === "POST").map(([url]) => url)
    ).toEqual(["/api/applicants/3/notes", "/api/applicants/9/notes"]);
    current.resolve(reply(201, note({ id: 9, applicantId: 9, body: "B" })));
    await flushPromises();
    expect(wrapper.find(".note-text").text()).toBe("B");
  });
});

describe("ApplicantNotes stale edits", () => {
  it.each(["success", "http-error", "network-error"])(
    "ignores an old PATCH %s without cancelling B's edit",
    async (outcome) => {
      const old = deferred<ReturnType<typeof reply>>();
      vi.stubGlobal(
        "fetch",
        vi.fn((url: string, init?: RequestInit) => {
          if (url === "/api/auth/me") return Promise.resolve(reply(200, me));
          if (init?.method === "PATCH") return old.promise;
          return Promise.resolve(
            reply(200, [note(url.includes("/9/") ? { id: 9, applicantId: 9, body: "B note" } : {})])
          );
        })
      );
      const wrapper = mountNotes();
      await flushPromises();
      await wrapper.find('[aria-label="Edit this note"]').trigger("click");
      await wrapper.find(".note-edit textarea").setValue("A edit");
      await wrapper.find('[data-test="note-edit-actions"] button:last-child').trigger("click");
      await wrapper.setProps({ applicantId: 9 });
      await flushPromises();
      await wrapper.find('[aria-label="Edit this note"]').trigger("click");
      await wrapper.find(".note-edit textarea").setValue("B edit");
      if (outcome === "network-error") old.reject(new Error("Old edit failed"));
      else
        old.resolve(
          reply(
            outcome === "success" ? 200 : 500,
            outcome === "success" ? note({ body: "A edit" }) : { error: "Old edit failed" }
          )
        );
      await flushPromises();
      expect(wrapper.find(".note-edit textarea").element).toHaveProperty("value", "B edit");
      expect(
        wrapper.find('[data-test="note-edit-actions"] button:last-child').attributes("disabled")
      ).toBeUndefined();
      expect(wrapper.text()).not.toContain("Old edit failed");
      expect(wrapper.text()).not.toContain("Unable to save the note.");
    }
  );
});

describe("ApplicantNotes stale deletes", () => {
  it.each(["success", "http-error", "network-error"])(
    "ignores an old DELETE %s without changing B's confirmation",
    async (outcome) => {
      const old = deferred<ReturnType<typeof reply>>();
      vi.stubGlobal(
        "fetch",
        vi.fn((url: string, init?: RequestInit) => {
          if (url === "/api/auth/me") return Promise.resolve(reply(200, me));
          if (init?.method === "DELETE") return old.promise;
          return Promise.resolve(
            reply(200, [note(url.includes("/9/") ? { id: 9, applicantId: 9, body: "B note" } : {})])
          );
        })
      );
      const wrapper = mountNotes();
      await flushPromises();
      await wrapper.find('[aria-label="Delete this note"]').trigger("click");
      await confirmButton(wrapper).trigger("click");
      await wrapper.setProps({ applicantId: 9 });
      await flushPromises();
      await wrapper.find('[aria-label="Delete this note"]').trigger("click");
      if (outcome === "network-error") old.reject(new Error("Old delete failed"));
      else old.resolve(reply(outcome === "success" ? 204 : 500, { error: "Old delete failed" }));
      await flushPromises();
      expect(wrapper.text()).toContain("Delete this note?");
      expect(wrapper.text()).toContain("“B note”");
      expect(confirmButton(wrapper).attributes("disabled")).toBeUndefined();
      expect(wrapper.find(".note-text").text()).toBe("B note");
      expect(wrapper.text()).not.toContain("Old delete failed");
      expect(wrapper.text()).not.toContain("Unable to delete the note.");
    }
  );
});

describe("ApplicantNotes async continuation boundaries", () => {
  it("does not restart a notes read after unmounting during the session read", async () => {
    const session = deferred<ReturnType<typeof reply>>();
    const fetchMock = vi.fn(() => session.promise);
    vi.stubGlobal("fetch", fetchMock);
    const wrapper = mountNotes();
    wrapper.unmount();
    session.resolve(reply(200, me));
    await flushPromises();
    expect(fetchMock.mock.calls).toHaveLength(1);
  });

  it.each(["POST", "PATCH", "DELETE"])(
    "ignores %s when the applicant changes during JSON decoding",
    async (method) => {
      const body = deferred<unknown>();
      vi.stubGlobal(
        "fetch",
        vi.fn((url: string, init?: RequestInit) => {
          if (url === "/api/auth/me") return Promise.resolve(reply(200, me));
          if (init?.method === method)
            return Promise.resolve({
              ok: method !== "DELETE",
              status: method === "DELETE" ? 500 : 200,
              json: () => body.promise,
            });
          return Promise.resolve(
            reply(200, [note(url.includes("/9/") ? { id: 9, applicantId: 9, body: "B note" } : {})])
          );
        })
      );
      const wrapper = mountNotes();
      await flushPromises();
      if (method === "POST") {
        await wrapper.find('[data-test="notes-composer"] textarea').setValue("A draft");
        await wrapper.find('[data-test="notes-composer"]').trigger("keydown.enter");
      } else if (method === "PATCH") {
        await wrapper.find('[aria-label="Edit this note"]').trigger("click");
        await wrapper.find('[data-test="note-edit-actions"] button:last-child').trigger("click");
      } else {
        await wrapper.find('[aria-label="Delete this note"]').trigger("click");
        await confirmButton(wrapper).trigger("click");
      }
      await flushPromises();
      await wrapper.setProps({ applicantId: 9 });
      await flushPromises();
      await wrapper.find('[data-test="notes-composer"] textarea').setValue("B draft");
      body.resolve(
        method === "DELETE" ? { error: "Old deletion" } : note({ body: "Old response" })
      );
      await flushPromises();
      expect(wrapper.findAll(".note-text").map((entry) => entry.text())).toEqual(["B note"]);
      expect(wrapper.find('[data-test="notes-composer"] textarea').element).toHaveProperty(
        "value",
        "B draft"
      );
      expect(wrapper.text()).not.toContain("Old deletion");
    }
  );

  it.each(["PATCH", "DELETE"])(
    "does not release B's pending %s when A's result arrives",
    async (method) => {
      const old = deferred<ReturnType<typeof reply>>();
      const current = deferred<ReturnType<typeof reply>>();
      const fetchMock = vi.fn((url: string, init?: RequestInit) => {
        if (url === "/api/auth/me") return Promise.resolve(reply(200, me));
        if (init?.method === method) return url.endsWith("/1") ? old.promise : current.promise;
        return Promise.resolve(
          reply(200, [note(url.includes("/9/") ? { id: 9, applicantId: 9, body: "B note" } : {})])
        );
      });
      vi.stubGlobal("fetch", fetchMock);
      const wrapper = mountNotes();
      await flushPromises();
      const beginWrite = async () => {
        if (method === "PATCH") {
          await wrapper.find('[aria-label="Edit this note"]').trigger("click");
          await wrapper.find('[data-test="note-edit-actions"] button:last-child').trigger("click");
        } else {
          await wrapper.find('[aria-label="Delete this note"]').trigger("click");
          await confirmButton(wrapper).trigger("click");
        }
      };
      await beginWrite();
      await wrapper.setProps({ applicantId: 9 });
      await flushPromises();
      await beginWrite();
      expect(fetchMock.mock.calls.filter(([, init]) => init?.method === method)).toHaveLength(2);
      old.resolve(reply(method === "PATCH" ? 200 : 204, note()));
      await flushPromises();
      const pendingButton =
        method === "PATCH"
          ? wrapper.find('[data-test="note-edit-actions"] button:last-child')
          : confirmButton(wrapper);
      expect(pendingButton.attributes("disabled")).toBeDefined();
      current.resolve(
        reply(method === "PATCH" ? 200 : 204, note({ id: 9, applicantId: 9, body: "B saved" }))
      );
      await flushPromises();
      expect(wrapper.find(".note-edit").exists()).toBe(false);
      expect(wrapper.text()).not.toContain("Delete this note?");
      if (method === "PATCH") expect(wrapper.find(".note-text").text()).toBe("B saved");
      else expect(wrapper.findAll(".note")).toHaveLength(0);
    }
  );
});

describe("ApplicantNotes author identity", () => {
  it.each([
    { employeeId: 1, owns: true },
    { employeeId: 2, owns: false },
  ])("compares the canonical employee ID $employeeId", async ({ employeeId, owns }) => {
    vi.stubGlobal("fetch", scriptedFetch({ list: [note({ employeeId })] }));
    const wrapper = mountNotes();
    await flushPromises();
    expect(wrapper.findAll('[aria-label="Edit this note"]')).toHaveLength(owns ? 1 : 0);
    expect(wrapper.findAll('[aria-label="Delete this note"]')).toHaveLength(owns ? 1 : 0);
    expect(wrapper.findAll(".note.mine")).toHaveLength(owns ? 1 : 0);
  });
});

describe("ApplicantNotes", () => {
  it("loads the given applicant's thread and renders it as messages", async () => {
    const fetchMock = scriptedFetch({
      list: [
        note(),
        note({
          id: 2,
          body: "Agreed, booking the technical.",
          createdAt: new Date(Date.now() + 60_000).toISOString(),
        }),
      ],
    });
    vi.stubGlobal("fetch", fetchMock);

    const wrapper = mountNotes();
    await flushPromises();

    expect(fetchMock.mock.calls.map((call) => String(call[0]))).toEqual([
      "/api/auth/me",
      "/api/applicants/3/notes",
    ]);
    expect(wrapper.find('[data-test="notes-day"]').text()).toBe("Today");
    expect(wrapper.findAll(".note")).toHaveLength(2);
    expect(wrapper.findAll('[data-test="note-avatar"]')).toHaveLength(1);
    expect(wrapper.findAll('[data-test="note-author"]')).toHaveLength(1);
    expect(wrapper.find('[data-test="note-author"]').text()).toBe("Jane Doe");
    expect(wrapper.findAll(".note-text")[1]!.text()).toContain("booking the technical");
  });

  it("re-reads the thread when the drawer switches to another applicant", async () => {
    const fetchMock = scriptedFetch({ list: [note()] });
    vi.stubGlobal("fetch", fetchMock);

    const wrapper = mountNotes();
    await flushPromises();
    await wrapper.setProps({ applicantId: 9 });
    await flushPromises();

    expect(fetchMock.mock.calls.map((call) => String(call[0]))).toEqual([
      "/api/auth/me",
      "/api/applicants/3/notes",
      "/api/applicants/9/notes",
    ]);
  });

  it("says so when there are no notes yet", async () => {
    vi.stubGlobal("fetch", scriptedFetch({ list: [] }));
    const wrapper = mountNotes();
    await flushPromises();
    expect(wrapper.find('[data-test="notes-hint"]').text()).toContain("No notes yet");
  });

  it("sends the trimmed body and appends the saved note to the thread", async () => {
    const sent: RequestInit[] = [];
    const fetchMock = scriptedFetch({
      list: [],
      post: (init) => {
        sent.push(init);
        return { status: 201, body: note({ id: 5, body: "Phone screen booked." }) };
      },
    });
    vi.stubGlobal("fetch", fetchMock);

    const wrapper = mountNotes();
    await flushPromises();

    const composer = wrapper.find('[data-test="notes-composer"] textarea');
    await composer.setValue("  Phone screen booked.  ");
    await wrapper.find('[data-test="notes-composer"]').trigger("keydown.enter");
    await flushPromises();

    expect(sent).toHaveLength(1);
    expect(bodyOf(sent[0])).toEqual({ body: "Phone screen booked." });
    expect((composer.element as HTMLTextAreaElement).value).toBe("");
    expect(wrapper.findAll(".note")).toHaveLength(1);
    expect(wrapper.text()).toContain("Phone screen booked.");
  });

  it("sends from the button as well as Enter, and refuses an empty draft", async () => {
    const sent: RequestInit[] = [];
    vi.stubGlobal(
      "fetch",
      scriptedFetch({
        list: [],
        post: (init) => {
          sent.push(init);
          return { status: 201, body: note({ id: 6, body: "From the button." }) };
        },
      })
    );
    const wrapper = mountNotes();
    await flushPromises();

    const send = wrapper.find('[aria-label="Send note"]');
    expect(send.attributes("disabled")).toBeDefined();
    await wrapper.find('[data-test="notes-composer"] textarea').setValue("From the button.");
    await send.trigger("click");
    await flushPromises();

    expect(sent).toHaveLength(1);
    expect(bodyOf(sent[0])).toEqual({ body: "From the button." });
  });

  it("ignores whitespace-only input", async () => {
    const fetchMock = scriptedFetch({ list: [] });
    vi.stubGlobal("fetch", fetchMock);
    const wrapper = mountNotes();
    await flushPromises();

    await wrapper.find('[data-test="notes-composer"] textarea').setValue("   ");
    await wrapper.find('[data-test="notes-composer"]').trigger("keydown.enter");
    await flushPromises();

    expect(fetchMock.mock.calls).toHaveLength(2);
  });

  it("keeps the draft and reports a failed send", async () => {
    vi.stubGlobal(
      "fetch",
      scriptedFetch({
        list: [],
        post: () => ({
          status: 403,
          body: { error: "You do not have permission to perform this action." },
        }),
      })
    );
    const wrapper = mountNotes();
    await flushPromises();

    const composer = wrapper.find('[data-test="notes-composer"] textarea');
    await composer.setValue("Keep me.");
    await wrapper.find('[data-test="notes-composer"]').trigger("keydown.enter");
    await flushPromises();

    expect(wrapper.text()).toContain("You do not have permission to perform this action.");
    expect((composer.element as HTMLTextAreaElement).value).toBe("Keep me.");
    expect(wrapper.findAll(".note")).toHaveLength(0);
  });

  it("offers edit and delete on your own notes only", async () => {
    vi.stubGlobal(
      "fetch",
      scriptedFetch({
        list: [
          note(),
          note({
            id: 2,
            employeeId: 2,
            authorName: "Priya Patel",
            createdAt: new Date(Date.now() + 60_000).toISOString(),
          }),
        ],
      })
    );
    const wrapper = mountNotes();
    await flushPromises();

    expect(wrapper.findAll('[aria-label="Edit this note"]')).toHaveLength(1);
    expect(wrapper.findAll('[aria-label="Delete this note"]')).toHaveLength(1);
    expect(wrapper.findAll(".note.mine")).toHaveLength(1);
  });

  it("edits a note in place and shows it as edited", async () => {
    const patched: Array<{ url: string; init: RequestInit }> = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const method = (init?.method ?? "GET").toUpperCase();
      if (String(url) === "/api/auth/me") return reply(200, me);
      if (method === "GET") return reply(200, [note()]);
      patched.push({ url: String(url), init: init! });
      return reply(200, note({ body: "Corrected.", editedAt: new Date().toISOString() }));
    });
    vi.stubGlobal("fetch", fetchMock);

    const wrapper = mountNotes();
    await flushPromises();

    await wrapper.find('[aria-label="Edit this note"]').trigger("click");
    await flushPromises();
    expect(wrapper.find(".note-edit").exists()).toBe(true);

    await wrapper.find(".note-edit textarea").setValue("Corrected.");
    await wrapper.find('[data-test="note-edit-actions"] button:last-child').trigger("click");
    await flushPromises();

    expect(patched).toHaveLength(1);
    expect(patched[0]!.url).toBe("/api/applicant-notes/1");
    expect(bodyOf(patched[0]!.init)).toEqual({ body: "Corrected." });
    expect(wrapper.find(".note-edit").exists()).toBe(false);
    expect(wrapper.find(".note-text").text()).toContain("Corrected.");
    expect(wrapper.find('[data-test="note-edited"]').exists()).toBe(true);
  });

  it("cancels an edit without writing", async () => {
    const fetchMock = scriptedFetch({ list: [note()] });
    vi.stubGlobal("fetch", fetchMock);
    const wrapper = mountNotes();
    await flushPromises();

    await wrapper.find('[aria-label="Edit this note"]').trigger("click");
    await flushPromises();
    await wrapper.find(".note-edit textarea").setValue("Discard me.");
    await wrapper.find('[data-test="note-edit-actions"] button:first-child').trigger("click");
    await flushPromises();

    expect(wrapper.find(".note-edit").exists()).toBe(false);
    expect(wrapper.find(".note-text").text()).toContain("Strong CV");
    expect(fetchMock.mock.calls).toHaveLength(2);
  });

  it("deletes through the shared confirmation dialog", async () => {
    const deleted: string[] = [];
    vi.stubGlobal(
      "fetch",
      scriptedFetch({
        list: [note()],
        delete: () => {
          deleted.push("/api/applicant-notes/1");
          return { status: 204 };
        },
      })
    );
    const wrapper = mountNotes();
    await flushPromises();

    await wrapper.find('[aria-label="Delete this note"]').trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("Delete this note?");
    expect(wrapper.text()).toContain("Strong CV");
    expect(deleted).toHaveLength(0);

    await confirmButton(wrapper).trigger("click");
    await flushPromises();

    expect(deleted).toEqual(["/api/applicant-notes/1"]);
    expect(wrapper.findAll(".note")).toHaveLength(0);
    expect(wrapper.text()).toContain("No notes yet");
  });

  it("keeps the note and the dialog open when a delete fails", async () => {
    vi.stubGlobal(
      "fetch",
      scriptedFetch({
        list: [note()],
        delete: () => ({ status: 403, body: { error: "You can only delete a note you wrote." } }),
      })
    );
    const wrapper = mountNotes();
    await flushPromises();

    await wrapper.find('[aria-label="Delete this note"]').trigger("click");
    await flushPromises();
    await confirmButton(wrapper).trigger("click");
    await flushPromises();

    expect(wrapper.text()).toContain("You can only delete a note you wrote.");
    expect(wrapper.findAll(".note")).toHaveLength(1);
  });

  it("reports a failed thread read instead of an empty conversation", async () => {
    vi.stubGlobal("fetch", scriptedFetch({ listStatus: 500, list: { error: "Server exploded." } }));
    const wrapper = mountNotes();
    await flushPromises();
    expect(wrapper.text()).toContain("Server exploded.");
  });
});
