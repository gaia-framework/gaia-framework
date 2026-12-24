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
