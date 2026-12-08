import type { CreateWatcherParams, UpdateWatcherParams, Watcher, WatcherCheck } from '../models/watchers/Watcher';
import type { Transport } from '../transport';
import type { RequestOptions } from '../types';
import { createApiClientError } from './AuthClient';

export class WatchersClient {
  constructor(private readonly transport: Transport) {}

  async list(options?: RequestOptions): Promise<Watcher[]> {
    const response = await this.request('/watchers', 'GET', options);
    return (await response.json()).watchers;
  }

  async listChecks(id: string, options?: RequestOptions): Promise<WatcherCheck[]> {
    const response = await this.request(`/watchers/${encodeURIComponent(id)}/checks`, 'GET', options);
    return (await response.json()).checks;
  }

  async getCheck(id: string, checkId: string, options?: RequestOptions): Promise<WatcherCheck> {
    const path = '/watchers/' + encodeURIComponent(id) + '/checks/' + encodeURIComponent(checkId);
    const response = await this.request(path, 'GET', options);
    return (await response.json()).check;
  }

  get(id: string, options?: RequestOptions): Promise<Watcher> {
    return this.readWatcher(`/watchers/${encodeURIComponent(id)}`, 'GET', options);
  }

  create(input: CreateWatcherParams, options?: RequestOptions): Promise<Watcher> {
    return this.readWatcher('/watchers', 'POST', options, input);
  }

  update(id: string, input: UpdateWatcherParams, options?: RequestOptions): Promise<Watcher> {
    return this.readWatcher(`/watchers/${encodeURIComponent(id)}`, 'PATCH', options, input);
  }

  pause(id: string, options?: RequestOptions): Promise<Watcher> {
    return this.readWatcher(`/watchers/${encodeURIComponent(id)}/pause`, 'POST', options);
  }

  resume(id: string, options?: RequestOptions): Promise<Watcher> {
    return this.readWatcher(`/watchers/${encodeURIComponent(id)}/resume`, 'POST', options);
  }

  async delete(id: string, options?: RequestOptions): Promise<void> {
    await this.request(`/watchers/${encodeURIComponent(id)}`, 'DELETE', options);
  }

  private async readWatcher(
    path: string,
    method: string,
    options?: RequestOptions,
    input?: UpdateWatcherParams,
  ): Promise<Watcher> {
    const response = await this.request(path, method, options, input);
    return (await response.json()).watcher;
  }

  private async request(
    path: string,
    method: string,
    options?: RequestOptions,
    input?: UpdateWatcherParams,
  ): Promise<Response> {
    const headers = new Headers(options?.headers);

    if (input !== undefined) headers.set('Content-Type', 'application/json');

    const response = await this.transport.request(path, {
      method,
      headers,
      body: input === undefined ? undefined : JSON.stringify(input),
      signal: options?.signal,
    }, options?.token);

    if (!response.ok) {
      throw await createApiClientError(response, 'Unable to complete the watcher request.');
    }

    return response;
  }
}
