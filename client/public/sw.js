/* No offline shell, fetch interception or Cache Storage: private data stays online-only. */
function deliveryIdFrom(value) {
  if (!value || typeof value !== "object" || Object.keys(value).length !== 1) return null;
  return typeof value.deliveryId === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value.deliveryId
    )
    ? value.deliveryId
    : null;
}

function safeTaskUrl(value) {
  return typeof value === "string" &&
    /^(?:\/|\/(?:interviews|rar|final-assessments|offers)\/[1-9]\d*|\/induction\/[1-9]\d{0,9}|\/interview-review\/[a-z][a-z0-9-]*\/[1-9]\d*)$/.test(
      value
    )
    ? value
    : null;
}

async function readDelivery(deliveryId) {
  const response = await fetch(`/api/me/push/deliveries/${deliveryId}`, {
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
  });
  if (!response.ok) return null;
  const message = await response.json();
  if (!message || typeof message !== "object" || !safeTaskUrl(message.url)) return null;
  for (const field of ["title", "body", "tag"]) {
    if (typeof message[field] !== "string" || !message[field].trim() || message[field].length > 240)
      return null;
  }
  return message;
}

self.addEventListener("push", (event) => {
  event.waitUntil(
    (async () => {
      const deliveryId = deliveryIdFrom(event.data?.json());
      if (!deliveryId) return;
      const message = await readDelivery(deliveryId);
      if (!message) return;
      await self.registration.showNotification(message.title, {
        body: message.body,
        tag: message.tag,
        icon: "/icons/nlistly-192.png",
        data: { deliveryId },
      });
    })().catch(() => {
      /* Refusal/offline must not disclose notification content. */
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      const deliveryId = deliveryIdFrom(event.notification.data);
      if (!deliveryId) return;
      const message = await readDelivery(deliveryId);
      if (!message) return;
      const url = new URL(message.url, self.location.origin).href;
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const existing = windows.find((client) => client.url === url);
      if (existing) await existing.focus();
      else await self.clients.openWindow(url);
    })().catch(() => {
      /* Expired/revoked deliveries have no navigation authority. */
    })
  );
});
