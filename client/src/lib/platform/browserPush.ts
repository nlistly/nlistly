import { reactive } from "vue";
import {
  PUSH_EVENT_TYPES,
  type BrowserPushSubscription,
  type PushConfiguration,
  type PushEventType,
  type PushSubscriptionState,
} from "@nlistly/shared";

const eventTitles: Record<PushEventType, string> = {
  panel_assigned: "Panel assigned",
  screen_cvs: "Screen CVs",
  publish_notes: "Publish notes",
  review_results: "Review results",
  final_assessments: "Final assessments",
  offer_updates: "Offer updates",
  induction_work: "Outstanding induction work",
};
export const pushEventOptions = PUSH_EVENT_TYPES.map((value) => ({
  value,
  title: eventTitles[value],
}));
const defaultEvents = (): PushEventType[] =>
  PUSH_EVENT_TYPES.filter((type) => type !== "induction_work");
let lifecycleGeneration = 0;
// The queue orders controllers here; Web Locks also order other same-origin
// documents sharing the native PushManager subscription.
let browserMutation: Promise<unknown> = Promise.resolve();
function canCoordinateSubscription(): boolean {
  return !!navigator.locks && typeof navigator.locks.request === "function";
}
function serializeMutation<T>(operation: () => Promise<T>): Promise<T> {
  const locked = async (): Promise<T> => {
    if (!canCoordinateSubscription())
      throw new Error("Browser subscription coordination is unavailable");
    return await navigator.locks.request(
      "nlistly-push-subscription",
      { mode: "exclusive" },
      operation
    );
  };
  const result = browserMutation.then(locked, locked);
  browserMutation = result.catch(() => undefined);
  return result;
}
/** Invalidate pending opt-ins before logout or an observed account/session change. */
export function invalidatePushOperations() {
  ++lifecycleGeneration;
}

/** Closing persistent notifications is independent of network/logout success. */
export async function clearPushNotifications(
  stillCurrent: () => boolean = () => true
): Promise<void> {
  const lifecycle = lifecycleGeneration;
  const current = () => lifecycle === lifecycleGeneration && stillCurrent();
  try {
    if (!("serviceWorker" in navigator) || !current()) return;
    const registration = await navigator.serviceWorker.getRegistration("/");
    if (!current()) return;
    const notifications = await registration?.getNotifications();
    if (!current()) return;
    notifications?.forEach((notification) => notification.close());
  } catch {
    /* Browser cleanup must not prevent sign-out. */
  }
}

export async function cleanupPushForSignOut(stillSigningOut?: () => boolean): Promise<void> {
  // Logout revokes server opt-in, not the origin-wide native endpoint. Another
  // document may already be enabling a replacement sign-in on that endpoint.
  await clearPushNotifications(stillSigningOut);
}
export type PushPhase =
  | "loading"
  | "ready"
  | "insecure"
  | "unsupported"
  | "browser-denied"
  | "server-disabled"
  | "signed-out"
  | "error";

function configurationFrom(value: unknown): PushConfiguration {
  if (
    !value ||
    typeof value !== "object" ||
    !("enabled" in value) ||
    typeof value.enabled !== "boolean" ||
    !("publicKey" in value) ||
    (value.publicKey !== null && typeof value.publicKey !== "string") ||
    !("sessionEpoch" in value) ||
    (value.sessionEpoch !== null &&
      (typeof value.sessionEpoch !== "string" || !/^[a-f0-9]{64}$/.test(value.sessionEpoch))) ||
    !("employeeId" in value) ||
    (value.employeeId !== null &&
      (typeof value.employeeId !== "number" ||
        !Number.isSafeInteger(value.employeeId) ||
        value.employeeId <= 0)) ||
    (value.enabled && (!value.publicKey || !value.sessionEpoch || !value.employeeId))
  )
    throw new Error("Invalid push configuration");
  return {
    enabled: value.enabled,
    publicKey: value.publicKey,
    sessionEpoch: value.sessionEpoch,
    employeeId: value.employeeId,
  };
}

function bindingFrom(value: unknown): PushSubscriptionState {
  if (
    !value ||
    typeof value !== "object" ||
    !("subscribed" in value) ||
    typeof value.subscribed !== "boolean" ||
    !("events" in value) ||
    !Array.isArray(value.events) ||
    value.events.some((event) => !defaultEvents().includes(event)) ||
    new Set(value.events).size !== value.events.length
  )
    throw new Error("Invalid push status");
  return { subscribed: value.subscribed, events: value.events as PushEventType[] };
}

async function pushRequest(
  path: string,
  method = "GET",
  body?: unknown,
  sessionEpoch?: string | null
): Promise<unknown> {
  if (method !== "GET" && !sessionEpoch) throw new Error("A notification session is required");
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error("Notification request timed out"));
    }, 10000);
  });
  try {
    return await Promise.race([
      (async () => {
        const response = await fetch(`/api/me/push${path}`, {
          method,
          credentials: "same-origin",
          cache: "no-store",
          redirect: "error",
          signal: controller.signal,
          ...(method === "GET"
            ? {}
            : {
                headers: {
                  "Content-Type": "application/json",
                  "X-Nlistly-Push": "1",
                  "X-Nlistly-Push-Session": sessionEpoch!,
                },
                body: JSON.stringify(body),
              }),
        });
        if (!response.ok)
          throw new Error(
            "Couldn't verify notification settings. Check your session and try again."
          );
        // The deadline covers the body too, not just the response headers. A
        // stalled network read must not retain the origin-wide native lock.
        return response.status === 204 ? null : ((await response.json()) as unknown);
      })(),
      deadline,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function verifySession(expected: PushConfiguration): Promise<void> {
  const actual = configurationFrom(await pushRequest(""));
  if (
    !actual.enabled ||
    actual.sessionEpoch !== expected.sessionEpoch ||
    actual.employeeId !== expected.employeeId ||
    actual.publicKey !== expected.publicKey
  )
    throw new Error("Notification session changed");
}

export function createBrowserPush(identity: () => string | null, employeeId: () => number | null) {
  const state = reactive({
    phase: "loading" as PushPhase,
    busy: false,
    subscribed: false,
    events: defaultEvents(),
    error: "",
  });
  let revision = 0;
  let disposed = false;
  let configuration: PushConfiguration | null = null;
  let configurationIdentity: string | null = null;

  function reset() {
    ++revision;
    configuration = null;
    configurationIdentity = null;
    Object.assign(state, {
      phase: identity() ? "loading" : "signed-out",
      busy: false,
      subscribed: false,
      events: defaultEvents(),
      error: "",
    });
  }
  function dispose() {
    reset();
    disposed = true;
  }
  function begin() {
    const operation = ++revision;
    const account = identity();
    const employee = employeeId();
    const lifecycle = lifecycleGeneration;
    return () =>
      !disposed &&
      operation === revision &&
      lifecycle === lifecycleGeneration &&
      account !== null &&
      account === identity() &&
      employee !== null &&
      employee === employeeId();
  }
  function available(): boolean {
    if (!identity()) state.phase = "signed-out";
    else if (!window.isSecureContext) state.phase = "insecure";
    else if (
      !("serviceWorker" in navigator) ||
      !canCoordinateSubscription() ||
      typeof PushManager === "undefined" ||
      typeof Notification === "undefined"
    )
      state.phase = "unsupported";
    else if (Notification.permission === "denied") state.phase = "browser-denied";
    else return true;
    return false;
  }
  function failed() {
    state.phase = "error";
    state.subscribed = false;
    state.error =
      "Couldn't verify notification settings. Check your session and connection, then try again.";
  }

  async function load() {
    reset();
    if (disposed || !available()) return;
    const current = begin();
    state.busy = true;
    try {
      const value = await pushRequest("");
      if (!current()) return;
      const loaded = configurationFrom(value);
      if (loaded.enabled && loaded.employeeId !== employeeId()) throw new Error("Account changed");
      configuration = loaded;
      configurationIdentity = identity();
      if (!configuration.enabled) {
        state.phase = "server-disabled";
        return;
      }
      await serializeMutation(async () => {
        if (!current()) return;
        const registration = await navigator.serviceWorker.getRegistration("/");
        if (!current()) return;
        const subscription = await registration?.pushManager.getSubscription();
        if (!current()) return;
        if (subscription) {
          const value = await pushRequest(
            "/subscription/status",
            "POST",
            {
              endpoint: subscription.endpoint,
            },
            loaded.sessionEpoch
          );
          if (!current()) return;
          const binding = bindingFrom(value);
          state.subscribed = binding.subscribed;
          state.events = binding.subscribed ? binding.events : defaultEvents();
        }
        state.phase = "ready";
      });
    } catch {
      if (current()) failed();
    } finally {
      if (current()) state.busy = false;
    }
  }
  async function persist(allowPermission: boolean) {
    if (
      disposed ||
      state.busy ||
      state.phase !== "ready" ||
      !available() ||
      !configuration?.enabled ||
      !configuration.publicKey ||
      configuration.employeeId !== employeeId() ||
      configurationIdentity !== identity()
    )
      return;
    const events = [...state.events];
    if (
      !events.length ||
      events.some((event) => !defaultEvents().includes(event)) ||
      new Set(events).size !== events.length
    ) {
      state.error = "Choose at least one notification category.";
      return;
    }
    if (!allowPermission && Notification.permission !== "granted") {
      state.error =
        "Browser permission changed. Check browser settings, then enable notifications again.";
      return;
    }
    const current = begin();
    const publicKey = configuration.publicKey;
    const expected = configuration;
    const sessionEpoch = expected.sessionEpoch;
    let created: PushSubscription | null = null;
    let confirmed = false;
    state.busy = true;
    state.error = "";
    try {
      // Keep the permission request in the user's click gesture, before unrelated awaits.
      const permission =
        Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
      if (!current()) return;
      if (permission !== "granted") {
        state.phase = permission === "denied" ? "browser-denied" : "ready";
        state.error =
          permission === "default" ? "Permission was not granted. Choose Enable to try again." : "";
        return;
      }
      await serializeMutation(async () => {
        if (!current()) return;
        try {
          await verifySession(expected);
          if (!current()) return;
          const registered = await navigator.serviceWorker.getRegistration("/");
          if (!current()) return;
          if (!registered) throw new Error("Background worker is not registered");
          const registration = registered.active ? registered : await navigator.serviceWorker.ready;
          if (!current()) return;
          let subscription = await registration.pushManager.getSubscription();
          if (!current()) return;
          if (!subscription) {
            const encoded = publicKey.replace(/-/g, "+").replace(/_/g, "/");
            const key = Uint8Array.from(
              atob(encoded.padEnd(Math.ceil(encoded.length / 4) * 4, "=")),
              (character) => character.charCodeAt(0)
            );
            subscription = await registration.pushManager.subscribe({
              userVisibleOnly: true,
              applicationServerKey: key,
            });
            created = subscription;
          }
          if (!current()) return;
          const json = subscription.toJSON();
          if (!json.endpoint || !json.keys?.p256dh || !json.keys.auth)
            throw new Error("Invalid browser subscription");
          const dto: BrowserPushSubscription = {
            endpoint: json.endpoint,
            expirationTime: json.expirationTime ?? null,
            keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
          };
          await pushRequest("/subscription", "PUT", { subscription: dto, events }, sessionEpoch);
          if (!current()) return;
          const value = await pushRequest(
            "/subscription/status",
            "POST",
            {
              endpoint: subscription.endpoint,
            },
            sessionEpoch
          );
          if (!current()) return;
          const binding = bindingFrom(value);
          state.subscribed = binding.subscribed;
          state.events = binding.subscribed ? binding.events : defaultEvents();
          state.phase = "ready";
          if (!binding.subscribed) throw new Error("Binding was not confirmed");
          confirmed = true;
        } finally {
          if (created && (!confirmed || !current())) {
            try {
              await verifySession(expected);
              await created.unsubscribe();
            } catch {
              // Uncertain/replaced ownership must leave the shared endpoint alone.
            }
          }
        }
      });
    } catch {
      if (current()) failed();
    } finally {
      if (current()) state.busy = false;
    }
  }
  const enable = () => persist(true);
  const save = () => (state.subscribed ? persist(false) : Promise.resolve());

  async function disable() {
    if (
      disposed ||
      state.busy ||
      !identity() ||
      !("serviceWorker" in navigator) ||
      !configuration?.enabled ||
      configuration.employeeId !== employeeId() ||
      configurationIdentity !== identity()
    )
      return;
    const current = begin();
    if (!canCoordinateSubscription()) {
      state.phase = "unsupported";
      return;
    }
    const expected = configuration;
    const sessionEpoch = expected.sessionEpoch;
    state.busy = true;
    state.error = "";
    try {
      await serializeMutation(async () => {
        if (!current()) return;
        await verifySession(expected);
        if (!current()) return;
        const registration = await navigator.serviceWorker.getRegistration("/");
        if (!current()) return;
        const subscription = await registration?.pushManager.getSubscription();
        if (!current()) return;
        if (subscription) {
          await pushRequest(
            "/subscription",
            "DELETE",
            { endpoint: subscription.endpoint },
            sessionEpoch
          );
          if (!current()) return;
          const value = await pushRequest(
            "/subscription/status",
            "POST",
            {
              endpoint: subscription.endpoint,
            },
            sessionEpoch
          );
          if (!current()) return;
          if (bindingFrom(value).subscribed) throw new Error("Removal was not confirmed");
          await verifySession(expected);
          if (!current()) return;
          await subscription.unsubscribe();
          if (!current()) return;
        }
        state.subscribed = false;
        state.events = defaultEvents();
        state.phase = "ready";
        await clearPushNotifications();
      });
    } catch {
      if (current()) failed();
    } finally {
      if (current()) state.busy = false;
    }
  }
  return { state, load, reset, dispose, enable, save, disable };
}
