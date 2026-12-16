const privateNotification = (type) => {
  if (type === 'activity.updated') {
    return {
      title: 'GAIA Activity',
      body: 'An assignment update is ready to review.',
      inbox: '/activity',
      route: /^\/activity\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i,
    };
  }
  if (type === 'insight.available') {
    return {
      title: 'GAIA Insights',
      body: 'An update is ready to review.',
      inbox: '/insights',
      route: /^\/insights\/[A-Za-z0-9_-]{1,160}$/,
    };
  }
};

const privateTarget = (value, destination) => {
  try {
    const url = new URL(value, self.location.origin);
    if (url.origin === self.location.origin && destination.route.test(url.pathname)) {
      return url.pathname;
    }
  } catch {
    // Missing and malformed targets both fall back to the authenticated inbox.
  }

  return destination.inbox;
};

const privateMarker = (id) =>
  typeof id === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(id) ? id : undefined;

self.addEventListener('push', (event) => {
  if (!event.data) {
    return;
  }

  let payload;
  try {
    payload = event.data.json();
  } catch {
    return;
  }
  if (!payload || typeof payload !== 'object') return;
  const destination = privateNotification(payload.data?.notificationType);
  if (destination) {
    const { notificationType, url } = payload.data;
    const notificationId = privateMarker(payload.data.notificationId);
    event.waitUntil(self.registration.showNotification(destination.title, {
      body: destination.body,
      icon: '/gaia-app-icon-192.png',
      badge: '/favicon.png',
      tag: notificationId,
      data: { notificationId, notificationType, url: privateTarget(url, destination) },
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

// Leave chats, edited settings, other destinations and in-progress reviews untouched.
const openPrivateTarget = async (windows, targetUrl, destination) => {
  const inbox = self.location.origin + destination.inbox;
  const target = new URL(targetUrl, self.location.origin).href;
  const existing = windows.find((client) => client.url === target)
    || (destination.inbox === '/insights' && windows.find((client) => client.url === inbox));
  if (existing) {
    try {
      if (!existing.focused) await existing.focus();
      if (existing.url === target || await existing.navigate(targetUrl)) return;
    } catch {
      // The window may close between enumeration and activation.
    }
  }
  await self.clients.openWindow(targetUrl);
};

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const data = event.notification.data;
  const destination = privateNotification(data?.notificationType);
  const targetUrl = withNotificationReadMarker(
    destination ? privateTarget(data.url, destination) : data?.url,
    destination ? privateMarker(data.notificationId) : data?.notificationId,
  );
  if (!targetUrl) {
    return;
  }

  event.waitUntil((async () => {
    const clientList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (destination) return openPrivateTarget(clientList, targetUrl, destination);
    const existingClient = clientList.find((client) => 'focus' in client);

    if (existingClient) {
      await existingClient.focus();
      await existingClient.navigate(targetUrl);
      return;
    }

    await self.clients.openWindow(targetUrl);
  })());
});
