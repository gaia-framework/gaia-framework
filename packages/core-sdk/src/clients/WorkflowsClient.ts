import type {
  Workflow,
  WorkflowDefinition,
  WorkflowDraftInput,
  WorkflowResourceBindings,
  WorkflowEvent,
  WorkflowExecution,
  WorkflowStep,
  WorkflowValidation,
  WorkflowValue,
  WorkflowVersion,
  WorkflowCapabilities,
  WorkflowBinding,
  WorkflowBindingInput,
  WorkflowToolApproval,
  WorkflowTemplate,
} from '../models/workflows/Workflow';
import type { Transport } from '../transport';
import type { RequestOptions } from '../types';
import { createApiClientError } from './AuthClient';

const workflow = (id: string) => '/workflows/' + encodeURIComponent(id);
const execution = (id: string) => '/workflow-executions/' + encodeURIComponent(id);

export interface WorkflowListQuery {
  limit?: number;
  cursor?: string;
  projectId?: string;
  status?: 'active' | 'archived';
  search?: string;
}

export interface WorkflowExecutionQuery extends Omit<WorkflowListQuery, 'status' | 'search'> {
  workflowId?: string;
  parentExecutionId?: string;
  status?: WorkflowExecution['status'];
  since?: string;
  until?: string;
}

export interface WorkflowCatalogQuery {
  conversationId?: string;
  projectId?: string;
  limit?: number;
  cursor?: string;
  search?: string;
}

export interface WorkflowListPage {
  workflows: Workflow[];
  nextCursor: string | null;
}
export interface WorkflowExecutionPage {
  executions: WorkflowExecution[];
  nextCursor: string | null;
}

function queryString(query: WorkflowListQuery | WorkflowExecutionQuery): string {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) {
    if (value !== undefined) params.set(name, String(value));
  }
  return params.size ? '?' + params.toString() : '';
}

export interface StartWorkflowOptions {
  version?: number;
  input?: WorkflowValue;
  runtimeProfile?: string;
  conversationId?: string;
}

export class WorkflowsClient {
  constructor(private readonly transport: Transport) {}

  private async raw(
    method: string,
    path: string,
    options?: RequestOptions,
    body?: unknown,
    extra?: Record<string, string>,
  ): Promise<Response> {
    const headers = new Headers(options?.headers);
    for (const [key, value] of Object.entries(extra ?? {})) headers.set(key, value);
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    const response = await this.transport.request(
      path,
      {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: options?.signal,
        ...(method === 'GET' && { cache: 'no-store' }),
      },
      options?.token,
    );
    if (!response.ok) throw await createApiClientError(response, 'Unable to complete the workflow request.');
    return response;
  }

  private async request<T>(
    method: string,
    path: string,
    options?: RequestOptions,
    body?: unknown,
    extra?: Record<string, string>,
  ): Promise<T> {
    const response = await this.raw(method, path, options, body, extra);
    return response.json();
  }

  async list(options?: RequestOptions): Promise<Workflow[]> {
    const items: Workflow[] = [];
    let cursor: string | null = null;
    do {
      const page: WorkflowListPage = await this.listPage({ cursor: cursor ?? undefined }, options);
      items.push(...page.workflows);
      cursor = page.nextCursor;
    } while (cursor);
    return items;
  }

  listPage(query: WorkflowListQuery = {}, options?: RequestOptions): Promise<WorkflowListPage> {
    return this.request('GET', '/workflows' + queryString(query), options);
  }

  async create(
    input: {
      name: string;
      draft?: WorkflowDraftInput;
      projectId?: string;
      resourceBindings?: WorkflowResourceBindings;
    },
    options?: RequestOptions,
  ): Promise<Workflow> {
    return (await this.request<{ workflow: Workflow }>('POST', '/workflows', options, input)).workflow;
  }

  async get(id: string, options?: RequestOptions): Promise<Workflow> {
    return (await this.request<{ workflow: Workflow }>('GET', workflow(id), options)).workflow;
  }

  async exportTemplate(id: string, version?: number, options?: RequestOptions): Promise<WorkflowTemplate> {
    const route = workflow(id) + '/template' + (version === undefined ? '' : '?version=' + version);
    return (await this.request<{ template: WorkflowTemplate }>('GET', route, options)).template;
  }

  async importTemplate(
    input: { template: WorkflowTemplate; bindings: Record<string, WorkflowValue>; name?: string; projectId?: string },
    options?: RequestOptions,
  ): Promise<Workflow> {
    return (await this.request<{ workflow: Workflow }>('POST', '/workflows/imports', options, input)).workflow;
  }

  async update(
    id: string,
    changes: { name?: string; status?: 'archived' },
    revision: number,
    options?: RequestOptions,
  ): Promise<Workflow> {
    return (
      await this.request<{ workflow: Workflow }>('PATCH', workflow(id), options, changes, {
        'If-Match': '"' + revision + '"',
      })
    ).workflow;
  }

  capabilities(context?: string | WorkflowCatalogQuery, options?: RequestOptions): Promise<WorkflowCapabilities> {
    const query = typeof context === 'string' ? { conversationId: context } : (context ?? {});
    return this.request('GET', '/workflow-capabilities' + queryString(query), options);
  }

  draft(
    id: string,
    options?: RequestOptions,
  ): Promise<{ draft: WorkflowDefinition; revision: number; resourceBindings?: WorkflowResourceBindings }> {
    return this.request('GET', workflow(id) + '/draft', options);
  }

  async saveDraft(
    id: string,
    draft: WorkflowDraftInput | { definition: WorkflowDraftInput; resourceBindings: WorkflowResourceBindings },
    revision: number,
    options?: RequestOptions,
  ): Promise<Workflow> {
    return (
      await this.request<{ workflow: Workflow }>('PUT', workflow(id) + '/draft', options, draft, {
        'If-Match': '"' + revision + '"',
      })
    ).workflow;
  }

  validate(
    id: string,
    draft: WorkflowDraftInput,
    options?: RequestOptions,
    resourceBindings?: WorkflowResourceBindings,
  ): Promise<WorkflowValidation> {
    return this.request('POST', workflow(id) + '/validations', options, { draft, resourceBindings });
  }

  async publish(id: string, revision: number, key: string, options?: RequestOptions): Promise<WorkflowVersion> {
    return (
      await this.request<{ version: WorkflowVersion }>(
        'POST',
        workflow(id) + '/versions',
        options,
        { revision },
        {
          'Idempotency-Key': key,
        },
      )
    ).version;
  }

  async versions(id: string, options?: RequestOptions): Promise<WorkflowVersion[]> {
    return (await this.request<{ versions: WorkflowVersion[] }>('GET', workflow(id) + '/versions', options)).versions;
  }

  async version(id: string, version: number, options?: RequestOptions): Promise<WorkflowVersion> {
    return (await this.request<{ version: WorkflowVersion }>('GET', workflow(id) + '/versions/' + version, options))
      .version;
  }

  async start(
    id: string,
    input: StartWorkflowOptions,
    key: string,
    options?: RequestOptions,
  ): Promise<WorkflowExecution> {
    return (
      await this.request<{ execution: WorkflowExecution }>('POST', workflow(id) + '/executions', options, input, {
        'Idempotency-Key': key,
      })
    ).execution;
  }

  async executions(workflowId?: string, options?: RequestOptions): Promise<WorkflowExecution[]> {
    const route = workflowId ? workflow(workflowId) + '/executions' : '/workflow-executions';
    const items: WorkflowExecution[] = [];
    let cursor: string | null = null;
    do {
      const page: WorkflowExecutionPage = await this.request(
        'GET',
        route + queryString({ cursor: cursor ?? undefined }),
        options,
      );
      items.push(...page.executions);
      cursor = page.nextCursor;
    } while (cursor);
    return items;
  }

  executionPage(query: WorkflowExecutionQuery = {}, options?: RequestOptions): Promise<WorkflowExecutionPage> {
    return this.request('GET', '/workflow-executions' + queryString(query), options);
  }

  async getExecution(id: string, options?: RequestOptions): Promise<WorkflowExecution> {
    return (await this.request<{ execution: WorkflowExecution }>('GET', execution(id), options)).execution;
  }

  async steps(id: string, options?: RequestOptions): Promise<WorkflowStep[]> {
    return (await this.request<{ steps: WorkflowStep[] }>('GET', execution(id) + '/steps', options)).steps;
  }

  async events(id: string, after = 0, options?: RequestOptions): Promise<WorkflowEvent[]> {
    return (await this.eventPage(id, after, 100, options)).events;
  }

  eventPage(
    id: string,
    after = 0,
    limit = 100,
    options?: RequestOptions,
  ): Promise<{ events: WorkflowEvent[]; nextCursor: number; highWater: number }> {
    return this.request('GET', execution(id) + '/events?after=' + after + '&limit=' + limit, options);
  }

  streamEvents(id: string, after = 0, options?: RequestOptions): Promise<Response> {
    return this.raw('GET', execution(id) + '/events', options, undefined, {
      Accept: 'text/event-stream',
      'Last-Event-ID': String(after),
    });
  }

  async cancel(id: string, key: string, options?: RequestOptions): Promise<WorkflowExecution> {
    return (
      await this.request<{ execution: WorkflowExecution }>(
        'POST',
        execution(id) + '/cancellations',
        options,
        {},
        { 'Idempotency-Key': key },
      )
    ).execution;
  }

  async decide(
    id: string,
    stepId: string,
    decision: 'approve' | 'reject',
    key: string,
    options?: RequestOptions,
  ): Promise<WorkflowExecution> {
    return (
      await this.request<{ execution: WorkflowExecution }>(
        'POST',
        execution(id) + '/signals',
        options,
        { stepId, decision },
        { 'Idempotency-Key': key },
      )
    ).execution;
  }

  async resolve(
    id: string,
    input:
      | { stepId: string; outcome: 'completed' | 'failed'; evidence: string; output?: WorkflowValue }
      | { stepId: string; outcome: 'repeat'; evidence: string; acknowledgeDuplicateRisk: true },
    key: string,
    options?: RequestOptions,
  ): Promise<WorkflowExecution> {
    return (
      await this.request<{ execution: WorkflowExecution }>('POST', execution(id) + '/resolutions', options, input, {
        'Idempotency-Key': key,
      })
    ).execution;
  }

  async rerun(id: string, key: string, options?: RequestOptions): Promise<WorkflowExecution> {
    const result = await this.request<{ execution: WorkflowExecution }>(
      'POST',
      execution(id) + '/reruns',
      options,
      {},
      { 'Idempotency-Key': key },
    );
    return result.execution;
  }

  async bindings(id: string, options?: RequestOptions): Promise<WorkflowBinding[]> {
    return (await this.request<{ bindings: WorkflowBinding[] }>('GET', workflow(id) + '/bindings', options)).bindings;
  }

  async bind(id: string, input: WorkflowBindingInput, options?: RequestOptions): Promise<WorkflowBinding> {
    return (await this.request<{ binding: WorkflowBinding }>('POST', workflow(id) + '/bindings', options, input))
      .binding;
  }

  async getBinding(id: string, bindingId: string, options?: RequestOptions): Promise<WorkflowBinding> {
    return (
      await this.request<{ binding: WorkflowBinding }>(
        'GET',
        workflow(id) + '/bindings/' + encodeURIComponent(bindingId),
        options,
      )
    ).binding;
  }

  async deliverWebhook(
    id: string,
    bindingId: string,
    payload: Record<string, WorkflowValue>,
    deliveryKey: string,
    options?: RequestOptions,
  ): Promise<WorkflowExecution> {
    const route = workflow(id) + '/bindings/' + encodeURIComponent(bindingId) + '/deliveries';
    return (
      await this.request<{ execution: WorkflowExecution }>('POST', route, options, payload, {
        'Idempotency-Key': deliveryKey,
      })
    ).execution;
  }

  async updateBinding(
    id: string,
    bindingId: string,
    changes: { status: 'active' | 'paused' },
    options?: RequestOptions,
  ): Promise<WorkflowBinding> {
    return (
      await this.request<{ binding: WorkflowBinding }>(
        'PATCH',
        workflow(id) + '/bindings/' + encodeURIComponent(bindingId),
        options,
        changes,
      )
    ).binding;
  }

  async retireBinding(id: string, bindingId: string, options?: RequestOptions): Promise<void> {
    await this.raw('DELETE', workflow(id) + '/bindings/' + encodeURIComponent(bindingId), options);
  }

  async toolApproval(id: string, options?: RequestOptions): Promise<WorkflowToolApproval> {
    return (
      await this.request<{ approval: WorkflowToolApproval }>(
        'GET',
        '/tool-operations/' + encodeURIComponent(id) + '/approval',
        options,
      )
    ).approval;
  }

  async decideTool(
    id: string,
    decision: 'approve' | 'reject',
    requestHash: string,
    key: string,
    options?: RequestOptions,
  ): Promise<WorkflowToolApproval> {
    return (
      await this.request<{ approval: WorkflowToolApproval }>(
        'POST',
        '/tool-operations/' + encodeURIComponent(id) + '/approval/decisions',
        options,
        { decision, requestHash },
        { 'Idempotency-Key': key },
      )
    ).approval;
  }
}
