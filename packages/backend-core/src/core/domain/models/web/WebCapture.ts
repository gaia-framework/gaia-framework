import type { ReasoningEffort } from '../llms/LLMSettings.js';

export interface WebScope {
  readonly userId: string;
  readonly conversationId: string;
  readonly runId: string;
  /** Transient execution authority, omitted from persisted capture scope. */
  readonly leaseOwnerId?: string;
}

export interface WebCaptureLink {
  readonly id: string;
  readonly url: string;
  readonly text?: string;
}

/** Immutable evidence observed by one accepted managed tool invocation. */
export interface WebCapture {
  readonly id: string;
  readonly scope: WebScope;
  readonly toolInvocationId: string;
  readonly provider: "tavily" | "firecrawl";
  readonly kind: "search_result" | "extracted_page";
  readonly url: string;
  readonly title?: string;
  /** Optional provider-supplied decoration, never answer evidence. */
  readonly faviconUrl?: string;
  readonly observedAt: string;
  /** Private search-query lineage for local read-window selection; never source metadata or evidence. */
  readonly readFocus?: string;
  /** Unverified provider estimate of publication or last update, not the fetch time. */
  readonly providerReportedDate?: string;
  readonly content: string;
  readonly contentTruncated?: boolean;
  readonly links: readonly WebCaptureLink[];
  readonly expiresAt?: string;
}

export interface WebSearchRequest {
  readonly query: string;
  readonly topic: "general" | "news";
  readonly searchDepth: "basic" | "advanced";
  readonly maxResults: number;
  readonly includeDomains?: readonly string[];
  readonly excludeDomains?: readonly string[];
  readonly startDate?: string;
  readonly endDate?: string;
  readonly language?: string;
  readonly filterByLanguage?: boolean;
  readonly filterByPublishedDate?: boolean;
}

/** An explicit refinement changes only the query of one accepted current-Run search. */
export interface WebSearchRefinementRequest {
  readonly query: string;
  readonly basedOnInvocationId: string;
}

export type WebSearchInput = WebSearchRequest | WebSearchRefinementRequest;

export interface WebProviderDocument {
  readonly url: string;
  readonly title?: string;
  readonly faviconUrl?: string;
  /** Unverified provider estimate of publication or last update. */
  readonly providerReportedDate?: string;
  readonly content: string;
  readonly contentTruncated?: boolean;
}

/** Explicit model/settings for the existing evidence audit. */
export interface WebAuditVerifierConfiguration {
  readonly model: string;
  /** Verifier-owned output policy; omitted values use that model's normal defaults. */
  readonly maxTokens?: number;
  readonly reasoningEffort?: ReasoningEffort;
}

/** Deployment policy snapshotted with the existing Run execution configuration. */
export interface WebRetrievalPolicy {
  readonly provider?: "tavily";
  readonly enabled: boolean;
  readonly firecrawlFallbackEnabled: boolean;
  readonly maxProviderCalls?: number;
  readonly maxEstimatedCostUsd?: number;
  readonly retentionDays: number;
  /** Optional model for the existing tool-free audit only; no automatic fallback or extra pass. */
  readonly auditVerifier?: WebAuditVerifierConfiguration;
  readonly estimatedCosts?: {
    readonly tavilySearch?: number;
    readonly tavilyAdvancedSearch?: number;
    readonly tavilyExtract?: number;
    readonly firecrawlExtract?: number;
  };
}
