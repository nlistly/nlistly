import { reactive } from "vue";

export const pwaState = reactive({
  updateReady: false,
  error: "",
  installAvailable: false,
  installed: false,
});
let registrationPromise: Promise<ServiceWorkerRegistration | null> | null = null;
interface InstallPrompt extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}
let installPrompt: InstallPrompt | null = null;
let listening = false;

export async function installPwa(): Promise<void> {
  const prompt = installPrompt;
  if (!prompt) return;
  installPrompt = null;
  pwaState.installAvailable = false;
  try {
    await prompt.prompt();
    await prompt.userChoice;
  } catch {
    pwaState.error = "Couldn't open the install prompt. Use your browser's install menu instead.";
  }
}

/** Register without caching private requests or interrupting drafts for an update. */
export function registerPwa(): Promise<ServiceWorkerRegistration | null> {
  if (!window.isSecureContext || !("serviceWorker" in navigator)) return Promise.resolve(null);
  if (!listening) {
    listening = true;
    pwaState.installed = window.matchMedia?.("(display-mode: standalone)").matches ?? false;
    window.addEventListener("beforeinstallprompt", (event) => {
      event.preventDefault();
      installPrompt = event as InstallPrompt;
      pwaState.installAvailable = true;
    });
    window.addEventListener("appinstalled", () => {
      installPrompt = null;
      pwaState.installAvailable = false;
      pwaState.installed = true;
    });
  }
  if (registrationPromise) return registrationPromise;
  registrationPromise = navigator.serviceWorker
    .register("/sw.js", { scope: "/", updateViaCache: "none" })
    .then((registration) => {
      pwaState.error = "";
      const readWaiting = () => {
        pwaState.updateReady = !!registration.waiting;
      };
      const observeInstalling = () => {
        registration.installing?.addEventListener("statechange", readWaiting);
      };
      readWaiting();
      observeInstalling();
      registration.addEventListener("updatefound", observeInstalling);
      return registration;
    })
    .catch(() => {
      pwaState.error = "Couldn't register the Nlistly background worker. Reload to try again.";
      registrationPromise = null;
      return null;
    });
  return registrationPromise;
}
