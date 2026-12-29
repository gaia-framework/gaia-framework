/** Explicit HTTPS origins only. Permit loopback HTTP for local development. */
export function trustedCodeOrigin(value?: string) {
  if (!value) return;
  try {
    const url = new URL(value);
    if (value !== url.origin && value !== url.origin + '/') return;
    if (
      url.protocol === 'https:' ||
      (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    )
      return url.origin;
  } catch {
    return;
  }
}

/** Use a same-origin deployment setting if available. Static builds can omit this endpoint. */
export async function assistantOrigin(buildOrigin: string | undefined, signal: AbortSignal, request = fetch) {
  const fallback = trustedCodeOrigin(buildOrigin);
  try {
    const response = await request('/code-settings.json', {
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    });
    if (!response.ok || !response.headers.get('content-type')?.startsWith('application/json')) return fallback;

    const data: unknown = await response.json();
    if (!data || typeof data !== 'object' || !('assistantOrigin' in data)) return fallback;
    const origin = data.assistantOrigin;
    if (origin === '') return fallback;
    return typeof origin === 'string' ? trustedCodeOrigin(origin) : undefined;
  } catch {
    return fallback;
  }
}

export function accessMessage(event: MessageEvent, peer: Window | null, origin: string, type: string) {
  const data = event.data;
  if (
    !peer ||
    event.source !== peer ||
    event.origin !== origin ||
    !origin ||
    data?.type !== type ||
    typeof data.state !== 'string' ||
    !/^[a-f0-9-]{36}$/.test(data.state)
  )
    return;
  return data.state as string;
}
