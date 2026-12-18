export * from './ActivityContinuity';
import type { AdviceRequest, OutcomeAdvice, ActivityDestination, ActivityContinuity, ActivityContinuityChange } from './ActivityContinuity';
import type { Transport } from '../transport';
import type { RequestOptions } from '../types';
import { createApiClientError } from './AuthClient';

export type ActivitySection = 'now' | 'monitoring' | 'history';
export type AssignmentLevel = 'track' | 'prepare' | 'review' | 'selected' | 'release';
export interface ActivityItem {
  changeLimit?: number;
  changesUsed?: number;
  id: string;
  source: string;
  sourceId: string;
  title: string;
  status: string;
  detail: string;
  updatedAt: string;
  revision: number;
  actions: string[];
  needsYou: boolean;
  conversationId?: string;
  projectId?: string;
  assistantId?: string;
  nextCheckAt?: string;
  done?: number;
  total?: number;
}
export interface ActivitySummary {
  needsYou: number;
  active: number;
  asOf: string;
  partial: string[];
}
export interface ActivityPage extends ActivitySummary {
  items: ActivityItem[];
  nextCursor?: string;
}
export interface DelegationCapabilities {
  frozen: boolean;
  policyRevision: number;
  metrics?: {
    pendingNotifications: number;
    oldestPendingSeconds: number;
    retries: number;
    duplicateChangesBlocked: number;
    completed: number;
    failed: number;
    uncertain: number;
  };
  planning?: { enabled: boolean; maxReplans: number; shadow: boolean };
  dailyChangeLimit?: number;
  dailyChangesUsed?: number;
  ownerDailyLimit?: number | null;
  contextAllowed?: boolean;
  contextAvailable?: boolean;
  workflows: boolean;
  reminders: boolean;
  selectedReminders?: boolean;
  releases?: boolean;
  releaseActions?: string[];
  resolverAvailable?: boolean;
  drafts: boolean;
  enabled: boolean;
  mode: 'off' | 'observe' | 'prepare' | 'execute';
  context: boolean;
  maxSteps: number;
}
export interface DelegationProposal {
  changeLimit?: number;
  replaces?: { id: string; revision: number };
  objective: string;
  steps?: string[];
  permission: AssignmentLevel;
  expiresAt?: string;
  projectId?: string;
  assistantId?: string;
  goalId?: string;
}
export interface Delegation extends ActivityItem {
  replaces?: DelegationProposal['replaces'];
  objective: string;
  permission: AssignmentLevel;
  expiresAt: string;
  goalId?: string;
  steps: {
    label: string;
    kind: string;
    status: string;
    detail: string;
    patch?: string;
    dependsOn?: number[];
    version?: number;
    executionId?: string;
    verifiedAt?: string;
    authorizedAt?: string;
  }[];
  events: { at: string; message: string }[];
  result?: string;
}
export interface ActivityDecision {
  revision: number;
  requestId: string;
}
function segment(id: string) {
  if (!id || id === '.' || id === '..' || id.includes('/') || id.includes('\\')) {
    throw new TypeError('Invalid assignment ID');
  }
  return encodeURIComponent(id);
}

export interface SelectionScope {
  projectId?: string;
  assistantId?: string;
}
export interface SelectionRef {
  deviceSessionId: string;
  selectionId: string;
}
export type PlanSelection = SelectionScope & {
  deviceSessionId: string;
  sequence: number;
  observedAt: string;
  purpose: 'plan';
} & ({ assignmentId: string; revision: number } | { url: string });
export class ActivityClient {
  constructor(private readonly transport: Transport) {}
  capabilities(options?: RequestOptions) {
    return this.request<DelegationCapabilities>('/me/delegations/capabilities', 'GET', options);
  }
  updatePolicy(
    input: { frozen: boolean; revision: number; contextAllowed?: boolean; ownerDailyLimit?: number | null },
    options?: RequestOptions,
  ) {
    return this.request<DelegationCapabilities>('/me/delegations/policy', 'POST', options, input);
  }
  policy(frozen: boolean, revision: number, options?: RequestOptions) {
    return this.request<DelegationCapabilities>('/me/delegations/policy', 'POST', options, {
      frozen,
      revision,
    });
  }
  continuity(scope: ActivityDestination = {}, options?: RequestOptions) {
    const params = new URLSearchParams();
    if (scope.projectId) params.set('projectId', scope.projectId);
    if (scope.assistantId) params.set('assistantId', scope.assistantId);
    return this.request<ActivityContinuity>(
      '/me/activity/continuity' + (params.size ? '?' + params : ''),
      'GET',
      options,
    );
  }
  getDelegationAdvice(input: AdviceRequest, options?: RequestOptions) {
    return this.request<OutcomeAdvice>('/me/delegations/advice', 'POST', options, input);
  }

  updateContinuity(input: ActivityContinuityChange, options?: RequestOptions) {
    return this.request<ActivityContinuity>('/me/activity/continuity', 'POST', options, input);
  }
  summary(options?: RequestOptions) {
    return this.request<ActivitySummary>('/me/activity/summary', 'GET', options);
  }
  list(section: ActivitySection = 'now', cursor?: string, options?: RequestOptions) {
    const q = new URLSearchParams({ section });
    if (cursor) q.set('cursor', cursor);
    return this.request<ActivityPage>('/me/activity?' + q, 'GET', options);
  }
  appointments(options?: RequestOptions) {
    return this.request<{ items: { label: string; title: string; startsAt: string }[]; incomplete: boolean }>(
      '/me/delegations/appointments',
      'GET',
      options,
    );
  }
  propose(input: DelegationProposal, options?: RequestOptions) {
    return this.request<Delegation>('/me/delegations/proposals', 'POST', options, input);
  }
  start(proposalId: string, decision: ActivityDecision, options?: RequestOptions) {
    return this.request<Delegation>('/me/delegations', 'POST', options, { proposalId, ...decision });
  }
  get(id: string, options?: RequestOptions) {
    return this.request<Delegation>('/me/delegations/' + segment(id), 'GET', options);
  }
  command(id: string, command: string, decision: ActivityDecision, options?: RequestOptions) {
    return this.request<Delegation>('/me/delegations/' + segment(id) + '/commands', 'POST', options, {
      command,
      ...decision,
    });
  }
  select(input: PlanSelection, options?: RequestOptions) {
    return this.request<{ title: string; selectionId: string; expiresAt: string }>(
      '/me/context/selections',
      'POST',
      options,
      input,
    );
  }
  resolve(input: SelectionRef & SelectionScope, options?: RequestOptions) {
    return this.request<{ steps: string[]; objective?: string }>(
      '/me/context/selections/resolve',
      'POST',
      options,
      input,
    );
  }
  clear(input: SelectionRef, options?: RequestOptions) {
    return this.request<{ cleared: boolean }>('/me/context/selections/clear', 'POST', options, input);
  }
  share(assignmentId: string, options?: RequestOptions) {
    return this.request<{ code: string; expiresAt: string }>('/me/context/handoffs', 'POST', options, {
      assignmentId,
    });
  }
  claim(code: string, options?: RequestOptions) {
    return this.request<Delegation>('/me/context/handoffs/claim', 'POST', options, { code });
  }
  revoke(code: string, options?: RequestOptions) {
    return this.request<{ revoked: boolean }>('/me/context/handoffs/revoke', 'POST', options, { code });
  }
  private async request<T>(
    path: string,
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    options?: RequestOptions,
    body?: object,
  ): Promise<T> {
    const headers = new Headers(options?.headers);
    if (body) headers.set('Content-Type', 'application/json');
    const response = await this.transport.request(
      path,
      {
        method,
        headers,
        signal: options?.signal,
        body: body ? JSON.stringify(body) : undefined,
      },
      options?.token,
    );
    if (!response.ok) throw await createApiClientError(response, 'Unable to complete the Activity request.');
    return response.json();
  }
}
