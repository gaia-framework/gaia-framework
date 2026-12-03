export function getAdminEnvironment(environment: string, apiUrl: string) {
  let host = 'Unavailable';
  let local = false;
  try {
    const url = new URL(apiUrl, window.location.origin);
    host = url.host;
    local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  } catch { /* Invalid configuration is shown without exposing raw URL values. */ }
  const configured = environment.trim().toLowerCase();
  const labels: Record<string, string> = { development: 'Development', staging: 'Staging', production: 'Production' };
  if (Object.hasOwn(labels, configured)) return { host, label: labels[configured] };
  return { host, label: configured === '' && local ? 'Development' : 'Unknown' };
}
