import { config } from "../config/config";

export const getWebSocketRouteUrl = (route: string): string => {
  let baseUrl = config.apiBaseUrl || 'localhost:3001';

  baseUrl = baseUrl.replace(/^https?:\/\//, '')
    .replace(/^wss?:\/\//, '');

  // If the page is loaded via HTTPS, we should use wss, else ws
  const protocol = window.location.protocol === 'https:' ? 'wss://' : 'ws://';

  const normalizedRoute = route.replace(/^\/+/, '');
  return `${protocol}${baseUrl}/${normalizedRoute}`;
};

export const getWebSocketUrl = (): string => getWebSocketRouteUrl('realtime');