import type { Transport } from '../transport';
import type { RequestOptions } from '../types';
import type {
  Insight,
  MailFollowUp,
  MailBriefing,
  ScheduleMailBriefing,
  FollowMailRequest,
  InsightCatchUp,
  ForecastComparison,
  NextAction,
  PlanScenario,
  InsightContinuity,
  InsightContinuityChange,
  InsightDestination,
  InsightSimulation,
  InsightQuiet,
  InsightAction,
  InsightEvidence,
  InsightFeedback,
  InsightReaction,
  InsightFilter,
  InsightPage,
  InsightPreferences,
  InsightPreview,
  ReminderTiming,
  InsightResult,
  InsightSource,
  InsightStatus,
  InsightDiagnostics,
  InsightHistoryPreview,
  InsightHistoryQuery,
} from '../models/insights/Insight';
import { createApiClientError } from './AuthClient';

function params(filter: InsightFilter) {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(filter)) {
    if (value != null) search.set(name, String(value));
  }
  return search.size ? '?' + search.toString() : '';
}

function segment(id: string) {
  if (!id || id === '.' || id === '..' || id.includes('/') || id.includes('\\')) {
    throw new TypeError('Invalid insight ID');
  }
  return encodeURIComponent(id);
}

export class InsightsClient {
  constructor(private readonly transport: Transport) {}

  mailBriefings(options?: RequestOptions) {
    return this.request<{ items: MailBriefing[] }>('/me/insights/mail-briefings', 'GET', options);
  }

  scheduleMailBriefing(input: ScheduleMailBriefing, options?: RequestOptions) {
    return this.request<MailBriefing>('/me/insights/mail-briefings', 'POST', options, input);
  }

  cancelMailBriefing(id: string, options?: RequestOptions) {
    return this.request<{ cancelled: true }>('/me/insights/mail-briefings/items/' + segment(id), 'DELETE', options);
  }

  mailFollowUps(options?: RequestOptions) {
    return this.request<{ items: MailFollowUp[] }>('/me/insights/mail-follow-ups', 'GET', options);
  }

  followMail(input: FollowMailRequest, options?: RequestOptions) {
    return this.request<MailFollowUp>('/me/insights/mail-follow-ups', 'POST', options, input);
  }

  cancelMailFollowUp(id: string, options?: RequestOptions) {
    return this.request<{ cancelled: true }>('/me/insights/mail-follow-ups/items/' + segment(id), 'DELETE', options);
  }

  continuity(scope: InsightDestination = {}, options?: RequestOptions) {
    return this.request<InsightContinuity>('/me/insights/continuity' + params(scope), 'GET', options);
  }
  recommendNextAction(
    input: InsightDestination & { revision: number; goalId?: string; availableMinutes?: number; availableUntil?: string },
    options?: RequestOptions,
  ) {
    return this.request<NextAction>('/me/insights/planning/next', 'POST', options, input);
  }

  comparePlanningScenario(
    input: InsightDestination & { revision: number; goalId: string; scenario: PlanScenario },
    options?: RequestOptions,
  ) {
    return this.request<ForecastComparison>('/me/insights/planning/scenario', 'POST', options, input);
  }

  updateContinuity(
    input: InsightDestination & { revision: number } & InsightContinuityChange,
    options?: RequestOptions,
  ) {
    return this.request<InsightContinuity>('/me/insights/continuity', 'POST', options, input);
  }

  status(options?: RequestOptions) {
    return this.request<InsightStatus>('/me/insights/status', 'GET', options);
  }

  catchUp(scope: InsightDestination = {}, options?: RequestOptions) {
    return this.request<InsightCatchUp>('/me/insights/catch-up' + params(scope), 'GET', options);
  }

  acknowledge(input: InsightDestination & { checkpoint: string }, options?: RequestOptions) {
    return this.request<{ reviewed: number }>('/me/insights/catch-up/acknowledge', 'POST', options, input);
  }

  quiet(input: InsightDestination & { preview?: InsightSimulation } = {}, options?: RequestOptions) {
    return this.request<InsightQuiet>('/me/insights/quiet', 'POST', options, input);
  }

  diagnostics(options?: RequestOptions) {
    return this.request<InsightDiagnostics>('/me/insights/diagnostics', 'GET', options);
  }
  previewHistory(query: InsightHistoryQuery, options?: RequestOptions) {
    return this.request<InsightHistoryPreview>('/me/insights/history/preview', 'POST', options, query);
  }
  importHistory(query: InsightHistoryQuery & { previewId: string; ids: string[] }, options?: RequestOptions) {
    return this.request<{ imported: number }>('/me/insights/history/import', 'POST', options, query);
  }

  preferences(options?: RequestOptions) {
    return this.request<InsightPreferences>('/me/insights/preferences', 'GET', options);
  }

  update(input: Partial<InsightPreferences> & { revision: number }, options?: RequestOptions) {
    return this.request<InsightPreferences>('/me/insights/preferences', 'PATCH', options, input);
  }

  sources(options?: RequestOptions & { destinationsOnly?: boolean }) {
    const path = options?.destinationsOnly
      ? '/me/insights/sources?destinationsOnly=true'
      : '/me/insights/sources';
    return this.request<{ sources: InsightSource[] }>(path, 'GET', options);
  }

  list(filter: InsightFilter = {}, options?: RequestOptions) {
    const query = params(filter);
    return this.request<InsightPage>(`/me/insights${query}`, 'GET', options);
  }

  briefing(filter: InsightFilter = {}, options?: RequestOptions) {
    const query = params(filter);
    return this.request<InsightPage>(`/me/insights/briefing${query}`, 'GET', options);
  }

  get(id: string, options?: RequestOptions) {
    return this.request<Insight>(`/me/insights/${segment(id)}`, 'GET', options);
  }

  evidence(id: string, options?: RequestOptions) {
    return this.request<{ evidence: InsightEvidence[] }>(
      `/me/insights/${segment(id)}/evidence`,
      'GET',
      options,
    );
  }

  response(id: string, input: InsightReaction, options?: RequestOptions) {
    return this.request<Insight>(`/me/insights/${segment(id)}/response`, 'POST', options, input);
  }

  feedback(id: string, input: InsightFeedback, options?: RequestOptions) {
    return this.request<Insight>(`/me/insights/${segment(id)}/feedback`, 'POST', options, input);
  }

  refresh(scope: Pick<InsightFilter, 'projectId' | 'assistantId'> = {}, options?: RequestOptions) {
    return this.request<{ queued: number }>('/me/insights/refresh', 'POST', options, scope);
  }

  clear(options?: RequestOptions) {
    return this.request<{ cleared: number }>('/me/insights/history', 'DELETE', options);
  }

  preview(
    id: string,
    input: { revision: number; action: InsightAction; reminderTiming?: ReminderTiming; remindAt?: string },
    options?: RequestOptions,
  ) {
    return this.request<InsightPreview>(
      `/me/insights/${segment(id)}/actions/preview`,
      'POST',
      options,
      input,
    );
  }

  confirm(id: string, input: { revision: number; previewId: string }, options?: RequestOptions) {
    return this.request<InsightResult>(`/me/insights/${segment(id)}/actions`, 'POST', options, input);
  }

  voice(
    input: { conversationId: string; sessionId: string } & (
      | { briefing?: boolean; offerId?: never; answer?: never }
      | { offerId: string; answer: 'accept' | 'decline'; briefing?: never }
    ),
    options?: RequestOptions,
  ) {
    return this.request<{ announcement: string | null; offerId?: string; count?: number; briefing?: string }>(
      '/me/insights/voice',
      'POST',
      options,
      input,
    );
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
    if (!response.ok) throw await createApiClientError(response, 'Unable to complete the Insights request.');
    return response.json();
  }
}
