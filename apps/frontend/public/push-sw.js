self.addEventListener('push', (event) => {
  if (!event.data) {
    return;
  }

  const payload = event.data.json();
  const title = payload.title || 'New notification';
  const options = {
    body: payload.body,
    icon: payload.icon || '/gaia-app-icon-192.png',
    badge: payload.badge || '/favicon.png',
    data: payload.data || {},
    ...(payload.data?.notificationType === 'watcher.match' && payload.data.notificationId
      ? { tag: payload.data.notificationId }
      : {}),
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

const withNotificationReadMarker = (targetUrl, notificationId) => {
  if (!targetUrl || !notificationId) {
    return targetUrl;
  }

  try {
    const parsedUrl = new URL(targetUrl, self.location.origin);
    parsedUrl.searchParams.set('notificationId', notificationId);

    if (parsedUrl.origin === self.location.origin) {
      return `${parsedUrl.pathname}${parsedUrl.search}${parsedUrl.hash}`;
    }

    return parsedUrl.toString();
  } catch {
    return targetUrl;
  }
};

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const targetUrl = withNotificationReadMarker(
    event.notification.data?.url,
    event.notification.data?.notificationId,
  );
  if (!targetUrl) {
    return;
  }

  event.waitUntil((async () => {
    const clientList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const existingClient = clientList.find((client) => 'focus' in client);

    if (existingClient) {
      await existingClient.focus();
      await existingClient.navigate(targetUrl);
      return;
    }

    await self.clients.openWindow(targetUrl);
  })());
});
