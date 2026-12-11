import { createApiClientError } from './AuthClient';
import type { Transport } from '../transport';
import type { RequestOptions } from '../types';

export type AdaptiveIdentityMode = 'off' | 'use' | 'learn';
export type IdentityJournalKind = 'experience' | 'reflection' | 'preference' | 'lesson';
export interface AdaptiveIdentitySettings {
  mode: AdaptiveIdentityMode;
  revision: number;
  available: boolean;
  learningAvailable: boolean;
  conversationLearningEnabled?: boolean;
  historyEnabled?: boolean;
  reflectionConfigured?: boolean;
  shadow?: boolean;
  worker?: {
    status: 'running' | 'stale' | 'unavailable';
    lastSeenAt: string | null;
    oldestPendingAgeMs: number | null;
  };
  voiceRoutes?: Record<
    'managed' | 'gateway' | 'direct',
    {
      profile: boolean;
      selfMemoryTools: boolean;
      learnsFromFinalSpeech: boolean;
    }
  >;
}
export interface IdentityRemovalImpact {
  entries: number;
  derivedEntries: number;
  sharedLessons: number;
  affectedTendenciesTruncated?: boolean;
  affectedTendencies?: { id: string; content: string }[];
}
export interface IdentityJournalRecord {
  id: string;
  kind: IdentityJournalKind;
  content: string;
  projectId: string | null;
  conversationId: string;
  messageId: string;
  evidence: string;
  occurredAt: string;
  recordedAt: string;
  revision: number;
  pinned: boolean;
  retired: boolean;
  author: 'identity' | 'owner' | 'shared';
  previousContent?: string;
  causeEntryId?: string;
}
export interface IdentityEntryDetail {
  entry: IdentityJournalRecord;
  related: { relation: string; entry: IdentityJournalRecord }[];
  actions: { functionName: string; status: string }[];
}

export interface IdentityJournalPage {
  entries: IdentityJournalRecord[];
  nextCursor?: string;
}
export interface IdentityJournalFilter {
  projectId?: string | null;
  kind?: IdentityJournalKind;
  query?: string;
  author?: IdentityJournalRecord['author'];
  status?: 'active' | 'retired';
  /** Inclusive lower and exclusive upper bounds on the time of the experience. */
  from?: string;
  to?: string;
  limit?: number;
  cursor?: string;
}

export class AdaptiveIdentityClient {
  constructor(private readonly transport: Transport) {}

  forAssistant(assistantId?: string) {
    const root =
      assistantId === undefined
        ? '/me/identity'
        : '/assistants/' + encodeURIComponent(assistantId) + '/identity';
    const request = async <T>(
      path: string,
      method: string,
      body?: unknown,
      options?: RequestOptions,
    ): Promise<T> => {
      const response = await this.transport.request(
        root + path,
        {
          method,
          signal: options?.signal,
          ...(body === undefined
            ? {}
            : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
        },
        options?.token,
      );
      if (!response.ok) throw await createApiClientError(response, 'Unable to access adaptive identity.');
      return response.status === 204 ? (undefined as T) : response.json();
    };
    return {
      settings: (options?: RequestOptions) =>
        request<AdaptiveIdentitySettings>('', 'GET', undefined, options),
      setMode: (mode: AdaptiveIdentityMode, revision: number, options?: RequestOptions) =>
        request<AdaptiveIdentitySettings>('', 'PUT', { mode, revision }, options),
      profile: (projectId?: string, options?: RequestOptions) =>
        request<IdentityJournalPage>(
          '/profile' + (projectId ? '?projectId=' + encodeURIComponent(projectId) : ''),
          'GET',
          undefined,
          options,
        ),
      journal: (filter: IdentityJournalFilter = {}, options?: RequestOptions) => {
        const search = new URLSearchParams();
        for (const [key, value] of Object.entries(filter)) {
          if (value !== undefined) search.set(key, value === null ? 'personal' : String(value));
        }
        return request<IdentityJournalPage>('/journal?' + search, 'GET', undefined, options);
      },
      changes: (projectId?: string, cursor?: string, options?: RequestOptions) => {
        const search = new URLSearchParams();
        if (projectId) search.set('projectId', projectId);
        if (cursor) search.set('cursor', cursor);
        return request<IdentityJournalPage>(
          '/changes' + (search.size ? '?' + search : ''),
          'GET',
          undefined,
          options,
        );
      },
      impact: (id?: string, options?: RequestOptions) =>
        request<IdentityRemovalImpact>(
          id ? '/journal/' + encodeURIComponent(id) + '/impact' : '/journal/impact',
          'GET',
          undefined,
          options,
        ),
      detail: (id: string, options?: RequestOptions) =>
        request<IdentityEntryDetail>('/journal/' + encodeURIComponent(id), 'GET', undefined, options),
      share: (id: string, revision: number, options?: RequestOptions) =>
        request<IdentityJournalRecord>(
          '/journal/' + encodeURIComponent(id) + '/share',
          'POST',
          { revision },
          options,
        ),
      revisions: (id: string, options?: RequestOptions) =>
        request<IdentityJournalPage>(
          '/journal/' + encodeURIComponent(id) + '/revisions',
          'GET',
          undefined,
          options,
        ),
      edit: (
        id: string,
        change: { revision: number; content?: string; pinned?: boolean; retired?: boolean },
        options?: RequestOptions,
      ) => request<IdentityJournalRecord>('/journal/' + encodeURIComponent(id), 'PATCH', change, options),
      forget: (id: string, revision: number, options?: RequestOptions) =>
        request<void>(
          '/journal/' + encodeURIComponent(id) + '?revision=' + revision,
          'DELETE',
          undefined,
          options,
        ),
      reflect: (projectId: string | null, options?: RequestOptions) =>
        request<{ queued: number }>('/reflect', 'POST', { projectId }, options),
      reset: (options?: RequestOptions) => request<void>('/journal', 'DELETE', undefined, options),
    };
  }
}
