/* GhostPost Web Push Service Worker */

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  if (!event.data) return;

  let data;
  try {
    data = event.data.json();
  } catch {
    data = { title: "GhostPost", body: event.data.text(), url: "/" };
  }

  const targetUrl = data.url || "/";
  const title = data.title || "GhostPost";
  const options = {
    body: data.body || "",
    icon: data.icon || "/icon-192.png",
    badge: data.badge || "/icon-192.png",
    image: data.image || undefined,
    tag: data.tag || undefined,
    renotify: Boolean(data.renotify ?? true),
    vibrate: [100, 50, 100],
    data: {
      url: targetUrl,
      kind: data.kind || "notification",
    },
  };

  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((windowClients) => {
        // Like Instagram: skip system popup if the user is actively viewing the exact chat/page
        const isViewingTarget = windowClients.some((client) => {
          if (!client.focused || client.visibilityState !== "visible") return false;
          try {
            const clientUrl = new URL(client.url);
            const destUrl = new URL(targetUrl, self.location.origin);
            return (
              clientUrl.pathname === destUrl.pathname &&
              clientUrl.search === destUrl.search
            );
          } catch {
            return false;
          }
        });

        if (isViewingTarget) return;
        return self.registration.showNotification(title, options);
      }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || "/";

  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((windowClients) => {
        const absoluteTarget = new URL(targetUrl, self.location.origin).href;

        // Focus an existing GhostPost window and navigate to the target route
        for (const client of windowClients) {
          if (client.url.startsWith(self.location.origin) && "focus" in client) {
            return client.focus().then((focused) => {
              if (focused && "navigate" in focused) {
                return focused.navigate(absoluteTarget);
              }
              return undefined;
            });
          }
        }

        // Otherwise open a new window/tab
        if (self.clients.openWindow) {
          return self.clients.openWindow(absoluteTarget);
        }
        return undefined;
      }),
  );
});
