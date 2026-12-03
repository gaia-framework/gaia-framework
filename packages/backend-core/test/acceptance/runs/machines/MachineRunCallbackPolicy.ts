import type { IncomingHttpHeaders } from 'node:http';

const callbackHeaderNames = ['authorization', 'content-type', 'content-length', 'x-gaia-artifact-path',
  'x-gaia-artifact-display-name', 'x-gaia-artifact-mime', 'x-gaia-artifact-length', 'x-gaia-artifact-sha256'] as const;
const upgradeHeaderNames = ['authorization', 'origin', 'sec-websocket-key', 'sec-websocket-version',
  'sec-websocket-protocol', 'sec-websocket-extensions', 'x-gaia-workspace-generation',
  'x-gaia-workspace-protocol', 'x-gaia-workspace-capabilities'] as const;

export function machineCallbackPath(raw?: string): string | undefined {
  const match = /^\/api\/v1\/workspaces\/runs\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})\/(artifacts|credentials\/renew)$/.exec(raw ?? '');
  if (!match) return undefined;
  const action = match[2] === 'artifacts' ? 'artifacts' : 'credentials/renew';
  return `/api/v1/workspaces/runs/${encodeURIComponent(match[1])}/${action}`;
}

export function machineCallbackHeaders(source: IncomingHttpHeaders): Record<string, string> {
  return selectHeaders(source, callbackHeaderNames);
}

export function machineUpgradeHeaders(source: IncomingHttpHeaders, apiPort: number): Record<string, string> {
  return { ...selectHeaders(source, upgradeHeaderNames), host: `127.0.0.1:${apiPort}`, connection: 'Upgrade', upgrade: 'websocket' };
}

function selectHeaders(source: IncomingHttpHeaders, names: readonly string[]): Record<string, string> {
  const selected: Record<string, string> = Object.create(null);
  // Only constant allowlisted names become keys; preserve Origin so upstream policy
  // still refuses browser management connections. Never forward proxy/Host headers.
  for (const name of names) {
    const value = source[name];
    if (value !== undefined) selected[name] = Array.isArray(value) ? value.join(',') : value;
  }
  return selected;
}
