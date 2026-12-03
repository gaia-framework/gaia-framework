import type {
  CreateTaskParams,
  ScheduledTask,
  TaskExecution,
  UpdateTaskParams,
} from '../models/tasks/ScheduledTask';
import type { Transport } from '../transport';
import type { RequestOptions } from '../types';

export class TasksClient {
  constructor(private readonly transport: Transport) {}

  list(options?: RequestOptions): Promise<ScheduledTask[]> {
    return this.read('/tasks', 'GET', undefined, options);
  }

  get(id: string, options?: RequestOptions): Promise<ScheduledTask> {
    return this.read(`/tasks/${encodeURIComponent(id)}`, 'GET', undefined, options);
  }

  create(input: CreateTaskParams, options?: RequestOptions): Promise<ScheduledTask> {
    return this.read('/tasks', 'POST', input, options);
  }

  update(id: string, input: UpdateTaskParams, options?: RequestOptions): Promise<ScheduledTask> {
    return this.read(`/tasks/${encodeURIComponent(id)}`, 'PUT', input, options);
  }

  async pause(id: string, options?: RequestOptions): Promise<void> {
    await this.request(`/tasks/${encodeURIComponent(id)}/pause`, 'POST', undefined, options);
  }

  resume(id: string, options?: RequestOptions): Promise<ScheduledTask> {
    return this.read(`/tasks/${encodeURIComponent(id)}/resume`, 'POST', undefined, options);
  }

  async cancel(id: string, options?: RequestOptions): Promise<void> {
    await this.request(`/tasks/${encodeURIComponent(id)}/cancel`, 'POST', undefined, options);
  }

  async delete(id: string, options?: RequestOptions): Promise<void> {
    await this.request(`/tasks/${encodeURIComponent(id)}`, 'DELETE', undefined, options);
  }

  listExecutions(id: string, options?: RequestOptions): Promise<TaskExecution[]> {
    return this.read(`/tasks/${encodeURIComponent(id)}/executions`, 'GET', undefined, options);
  }

  getExecution(id: string, executionId: string, options?: RequestOptions): Promise<TaskExecution> {
    return this.read(
      `/tasks/${encodeURIComponent(id)}/executions/${encodeURIComponent(executionId)}`,
      'GET',
      undefined,
      options,
    );
  }

  private async read<T>(path: string, method: string, body?: unknown, options?: RequestOptions): Promise<T> {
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
      const detail = taskErrorMessage(data);

      throw new Error(`${detail} (${response.status})`);
    }

    return response;
  }
}

function taskErrorMessage(data: unknown): string {
  const fallback = 'Unable to complete the scheduled task request';
  if (!data || typeof data !== 'object' || !('error' in data)) return fallback;

  const error = data.error;
  if (typeof error === 'string') return error;
  if (!error || typeof error !== 'object') return fallback;

  let issues: unknown = 'issues' in error ? error.issues : undefined;

  // Zod versions serialize either an issues array or JSON issues in message.
  if (!Array.isArray(issues) && 'message' in error && typeof error.message === 'string') {
    try {
      issues = JSON.parse(error.message);
    } catch {
      return fallback;
    }
  }

  if (!Array.isArray(issues)) return fallback;

  return issues.slice(0, 8).map(validationIssueMessage).filter(Boolean).join('; ') || fallback;
}

function validationIssueMessage(issue: unknown): string {
  if (!issue || typeof issue !== 'object' || !('message' in issue) || typeof issue.message !== 'string') {
    return '';
  }

  const path =
    'path' in issue && Array.isArray(issue.path)
      ? issue.path.filter((part) => typeof part === 'string' || typeof part === 'number').join('.')
      : '';

  return path ? `${path}: ${issue.message}` : issue.message;
}
