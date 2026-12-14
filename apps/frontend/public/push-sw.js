const insightTarget = (value) => {
  try {
    const url = new URL(value, self.location.origin);
    if (url.origin === self.location.origin && /^\/insights\/[A-Za-z0-9_-]{1,160}$/.test(url.pathname)) {
      return url.pathname;
    }
  } catch {
    // Missing and malformed targets both fall back to the authenticated inbox.
  }

  return '/insights';
};

self.addEventListener('push', (event) => {
  if (!event.data) {
    return;
  }

  const payload = event.data.json();
  if (payload.data?.notificationType === 'insight.available') {
    const { notificationId, notificationType, url } = payload.data;
    event.waitUntil(self.registration.showNotification('GAIA Insights', {
      body: 'An update is ready to review.',
      icon: '/gaia-app-icon-192.png',
      badge: '/favicon.png',
      tag: notificationId,
      data: { notificationId, notificationType, url: insightTarget(url) },
    }));

    return;
  }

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
    event.notification.data?.notificationType === 'insight.available'
      ? insightTarget(event.notification.data.url)
      : event.notification.data?.url,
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
