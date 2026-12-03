import type { NotificationPushConfig } from '../../services/NotificationService';
import type { NotificationService } from '../../services/NotificationService';

const DEVICE_ID_STORAGE_KEY = 'gaia.notifications.browserPushDeviceId';
const DEFAULT_SERVICE_WORKER_PATH = '/push-sw.js';

const getStorage = (): Storage | null => {
  if (typeof window === 'undefined') {
    return null;
  }

  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

export const browserPushSupported = (): boolean => (
  typeof window !== 'undefined'
  && 'Notification' in window
  && 'serviceWorker' in navigator
  && 'PushManager' in window
);

export const getBrowserNotificationPermission = (): NotificationPermission | 'unsupported' => {
  if (!browserPushSupported()) {
    return 'unsupported';
  }

  return Notification.permission;
};

export const getBrowserPushDeviceId = (): string | null => getStorage()?.getItem(DEVICE_ID_STORAGE_KEY) ?? null;

const ensureBrowserPushDeviceId = (): string => {
  const storage = getStorage();
  const existing = storage?.getItem(DEVICE_ID_STORAGE_KEY);

  if (existing) {
    return existing;
  }

  const next = typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `browser-${Date.now()}-${Math.random().toString(16).slice(2)}`;

  storage?.setItem(DEVICE_ID_STORAGE_KEY, next);
  return next;
};

const urlBase64ToUint8Array = (value: string): Uint8Array => {
  const padding = '='.repeat((4 - (value.length % 4)) % 4);
  const base64 = (value + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(base64);
  const output = new Uint8Array(raw.length);

  for (let index = 0; index < raw.length; index += 1) {
    output[index] = raw.charCodeAt(index);
  }

  return output;
};

const findPushServiceWorkerRegistration = async (serviceWorkerPath: string) => {
  const registrations = await navigator.serviceWorker.getRegistrations();
  return registrations.find((registration) => registration.active?.scriptURL.endsWith(serviceWorkerPath));
};

const waitForServiceWorkerActivation = async (
  registration: ServiceWorkerRegistration,
  serviceWorkerPath: string,
): Promise<ServiceWorkerRegistration> => {
  if (registration.active?.scriptURL.endsWith(serviceWorkerPath)) {
    return registration;
  }

  const worker = registration.installing ?? registration.waiting;
  if (worker) {
    await new Promise<void>((resolve, reject) => {
      const timeoutId = window.setTimeout(() => {
        reject(new Error('Browser push service worker did not become active in time. Refresh the page and try again.'));
      }, 10000);

      const handleStateChange = () => {
        if (worker.state === 'activated') {
          window.clearTimeout(timeoutId);
          worker.removeEventListener('statechange', handleStateChange);
          resolve();
          return;
        }

        if (worker.state === 'redundant') {
          window.clearTimeout(timeoutId);
          worker.removeEventListener('statechange', handleStateChange);
          reject(new Error('Browser push service worker became redundant before activation. Refresh the page and try again.'));
        }
      };

      worker.addEventListener('statechange', handleStateChange);
      handleStateChange();
    });
  } else {
    await navigator.serviceWorker.ready;
  }

  const activeRegistration = await findPushServiceWorkerRegistration(serviceWorkerPath);
  if (activeRegistration?.active) {
    return activeRegistration;
  }

  throw new Error('Browser push service worker is registered but not active for this page yet. Refresh the page and try again.');
};

export const ensureBrowserPushRegistration = async (
  notificationsService: NotificationService,
  config: NotificationPushConfig,
): Promise<void> => {
  if (!browserPushSupported()) {
    throw new Error('This browser does not support push notifications.');
  }

  if (!config.webPush.enabled || !config.webPush.publicKey) {
    throw new Error('Browser push is not enabled for this environment.');
  }

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error(permission === 'denied' ? 'Browser notification permission was denied.' : 'Browser notification permission was not granted.');
  }

  const serviceWorkerPath = config.webPush.serviceWorkerPath || DEFAULT_SERVICE_WORKER_PATH;
  const registration = await waitForServiceWorkerActivation(
    await navigator.serviceWorker.register(serviceWorkerPath),
    serviceWorkerPath,
  );
  const existingSubscription = await registration.pushManager.getSubscription();
  const subscription = existingSubscription ?? await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(config.webPush.publicKey) as BufferSource,
  });

  await notificationsService.registerPushEndpoint({
    provider: 'web_push',
    deviceType: 'browser',
    deviceId: ensureBrowserPushDeviceId(),
    address: subscription.endpoint,
    subscription: subscription.toJSON() as Record<string, unknown>,
    userAgent: navigator.userAgent,
    metadata: {
      permission,
      language: navigator.language,
    },
  });
};

export const reconcileBrowserPushRegistration = async (
  notificationsService: NotificationService,
  config: NotificationPushConfig,
): Promise<void> => {
  if (!browserPushSupported() || !config.webPush.enabled || !config.webPush.publicKey) {
    return;
  }

  if (Notification.permission !== 'granted') {
    return;
  }

  const serviceWorkerPath = config.webPush.serviceWorkerPath || DEFAULT_SERVICE_WORKER_PATH;
  const registration = await waitForServiceWorkerActivation(
    await navigator.serviceWorker.register(serviceWorkerPath),
    serviceWorkerPath,
  );
  const subscription = await registration.pushManager.getSubscription();

  if (!subscription) {
    return;
  }

  await notificationsService.registerPushEndpoint({
    provider: 'web_push',
    deviceType: 'browser',
    deviceId: ensureBrowserPushDeviceId(),
    address: subscription.endpoint,
    subscription: subscription.toJSON() as Record<string, unknown>,
    userAgent: navigator.userAgent,
    metadata: {
      permission: Notification.permission,
      language: navigator.language,
    },
  });
};

export const unregisterBrowserPush = async (
  notificationsService: NotificationService,
  config?: NotificationPushConfig | null,
): Promise<void> => {
  if (!browserPushSupported()) {
    return;
  }

  const serviceWorkerPath = config?.webPush.serviceWorkerPath || DEFAULT_SERVICE_WORKER_PATH;
  const registration = await findPushServiceWorkerRegistration(serviceWorkerPath);
  const subscription = await registration?.pushManager.getSubscription();

  if (subscription) {
    await subscription.unsubscribe();
  }

  const deviceId = getBrowserPushDeviceId();
  if (deviceId) {
    await notificationsService.unregisterPushEndpointByDevice({
      provider: 'web_push',
      deviceId,
    });
  }
};