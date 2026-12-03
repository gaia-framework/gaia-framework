import type { ComputerLifecycleAction } from '@gaia-framework/browser-sdk';

export interface ComputerLifecycleRequest {
  version: 1;
  ownerId: string;
  backend: string;
  computerId: string;
  action: ComputerLifecycleAction;
  operationId: string;
}
const PREFIX = 'gaia.computer.lifecycle.v1:';
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const ACTIONS: readonly string[] = ['start', 'drain', 'stop', 'delete'];
export type ComputerLifecycleStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;

/** Correlation only. Stored metadata and addresses never supply authentication or authority. */
export function computerLifecycleNamespace(endpoint: string, documentBase: string): string {
  const url = new URL(endpoint, documentBase);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.href.length > 2048) {
    throw new Error('Computer request storage requires a canonical backend address without credentials.');
  }
  return url.href;
}

function scopePrefix(ownerId: string, backend: string): string {
  // eslint-disable-next-line no-control-regex -- Storage keys reject ASCII control characters, including DEL.
  if (!ownerId || ownerId.length > 512 || /[\u0000-\u001f\u007f]/.test(ownerId)
    || computerLifecycleNamespace(backend, backend) !== backend) throw new Error('Computer request scope is unavailable.');
  return PREFIX + encodeURIComponent(ownerId) + ':' + encodeURIComponent(backend) + ':';
}

function requestKey(request: ComputerLifecycleRequest): string {
  return scopePrefix(request.ownerId, request.backend) + request.operationId;
}

function parse(raw: string): ComputerLifecycleRequest {
  if (!raw || new TextEncoder().encode(raw).byteLength > 4096) throw new Error('Saved Computer request is invalid; retain its original identity.');
  const value: unknown = JSON.parse(raw);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Saved Computer request is invalid.');
  const names = ['version', 'ownerId', 'backend', 'computerId', 'action', 'operationId'];
  if (Object.keys(value).length !== names.length || !names.every(name => Object.hasOwn(value, name))
    || !('version' in value) || value.version !== 1 || !('ownerId' in value) || typeof value.ownerId !== 'string'
    || !('backend' in value) || typeof value.backend !== 'string'
    || !('computerId' in value) || typeof value.computerId !== 'string' || !UUID.test(value.computerId)
    || !('operationId' in value) || typeof value.operationId !== 'string' || !UUID.test(value.operationId)
    || !('action' in value) || typeof value.action !== 'string' || !ACTIONS.includes(value.action)) {
    throw new Error('Saved Computer request is invalid; do not replace its original identity.');
  }
  const action = value.action;
  if (action !== 'start' && action !== 'drain' && action !== 'stop' && action !== 'delete') throw new Error('Saved Computer action is invalid.');
  const request: ComputerLifecycleRequest = {
    version: 1, ownerId: value.ownerId, backend: value.backend,
    computerId: value.computerId, action, operationId: value.operationId
  };
  scopePrefix(request.ownerId, request.backend);
  if (JSON.stringify(request) !== raw) throw new Error('Saved Computer request bytes changed.');

  return Object.freeze(request);
}

export function readComputerLifecycleRequests(storage: ComputerLifecycleStorage, ownerId: string, backend: string): readonly ComputerLifecycleRequest[] {
  const prefix = scopePrefix(ownerId, backend), requests: ComputerLifecycleRequest[] = [];
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (!key?.startsWith(prefix)) continue;
    const raw = storage.getItem(key);
    if (raw === null) throw new Error('Saved Computer request changed while reading.');
    const request = parse(raw);
    if (requestKey(request) !== key || request.ownerId !== ownerId || request.backend !== backend) throw new Error('Saved Computer request scope differs.');
    requests.push(request);
  }
  return requests;
}

export function beginComputerLifecycleRequest(storage: ComputerLifecycleStorage, input: ComputerLifecycleRequest): ComputerLifecycleRequest {
  const request = parse(JSON.stringify(input)), key = requestKey(request), raw = JSON.stringify(request), previous = storage.getItem(key);
  if (previous !== null && previous !== raw) throw new Error('Original Computer operation identity is already occupied.');
  storage.setItem(key, raw);
  if (storage.getItem(key) !== raw) throw new Error('Original Computer request could not be retained before dispatch.');
  return request;
}

/** Caller invokes this only after the SAME request received its positive successful response. */
export function completeComputerLifecycleRequest(storage: ComputerLifecycleStorage, input: ComputerLifecycleRequest): void {
  const request = parse(JSON.stringify(input)), key = requestKey(request), raw = JSON.stringify(request);
  if (storage.getItem(key) !== raw) throw new Error('Original Computer request changed before acknowledgement.');
  storage.removeItem(key);
  if (storage.getItem(key) !== null) throw new Error('Completed Computer request could not be removed.');
}
