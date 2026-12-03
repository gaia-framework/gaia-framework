import type {
  Project,
  CreateProjectParams,
  UpdateProjectParams,
} from '../models/projects/Project';
import type { Transport } from '../transport';
import type { RequestOptions } from '../types';

export class ProjectsClient {
  constructor(private readonly transport: Transport) {}

  list(options?: RequestOptions): Promise<Project[]> {
    return this.read('/projects', 'GET', undefined, options);
  }

  get(id: string, options?: RequestOptions): Promise<Project> {
    return this.read(this.path(id), 'GET', undefined, options);
  }

  create(
    input: CreateProjectParams,
    options?: RequestOptions,
  ): Promise<Project> {
    return this.read('/projects', 'POST', input, options);
  }

  update(
    id: string,
    input: UpdateProjectParams,
    options?: RequestOptions,
  ): Promise<Project> {
    return this.read(this.path(id), 'PATCH', input, options);
  }

  async delete(id: string, options?: RequestOptions): Promise<void> {
    await this.request(this.path(id), 'DELETE', undefined, options);
  }

  async moveConversation(
    conversationId: string,
    projectId: string | null,
    options?: RequestOptions,
  ): Promise<void> {
    await this.request(
      `/projects/conversations/${encodeURIComponent(conversationId)}`,
      'PUT',
      { projectId },
      options,
    );
  }

  private path(id: string): string {
    return `/projects/${encodeURIComponent(id)}`;
  }

  private async read<T>(
    path: string,
    method: string,
    body?: unknown,
    options?: RequestOptions,
  ): Promise<T> {
    const response = await this.request(path, method, body, options);

    return response.json();
  }

  private async request(
    path: string,
    method: string,
    body?: unknown,
    options?: RequestOptions,
  ): Promise<Response> {
    const headers = new Headers(options?.headers);
    if (body !== undefined) headers.set('Content-Type', 'application/json');

    const response = await this.transport.request(
      path,
      {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: options?.signal,
      },
      options?.token,
    );

    if (!response.ok) {
      const data: unknown = await response.json().catch(() => null);
      const detail =
        data &&
        typeof data === 'object' &&
        'error' in data &&
        typeof data.error === 'string'
          ? data.error
          : 'Unable to complete the project request';
      throw new Error(`${detail} (${response.status})`);
    }

    return response;
  }
}
