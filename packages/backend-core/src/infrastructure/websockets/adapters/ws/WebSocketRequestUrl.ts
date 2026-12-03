const WEBSOCKET_REQUEST_BASE_URL = "http://localhost";

export function parseWebSocketRequestUrl(requestTarget: string | undefined): URL | undefined {
  if (!requestTarget) {
    return undefined;
  }

  try {
    return new URL(requestTarget, WEBSOCKET_REQUEST_BASE_URL);
  } catch {
    return undefined;
  }
}

export function getWebSocketQueryParam(
  requestUrl: URL | undefined,
  name: string,
): string | undefined {
  return requestUrl?.searchParams.get(name) ?? undefined;
}
