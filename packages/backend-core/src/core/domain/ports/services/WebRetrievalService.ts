import type { MessageWebSources } from "../../models/messages/MessageWebSources.js";
import type { WebAuditVerifierConfiguration, WebRetrievalPolicy, WebScope } from "../../models/web/WebCapture.js";

export interface WebCitationCorrection {
  /** One bounded grounding review is required even when citation syntax is valid. */
  readonly groundingReview?: boolean;
  readonly unobservedUrls: readonly string[];
  readonly unobservedQuotes?: readonly string[];
  /** Complete authorized managed URL inventory, including captures omitted from bounded shown passages. */
  readonly managedUrls?: readonly string[];
  /** Explicit user/tool-result links that are permitted without claiming managed source provenance. */
  readonly permittedUrls?: readonly string[];
  /** Bounded canonical completed tool output, untrusted data and never managed capture provenance. */
  readonly additionalToolContext?: readonly string[];
  readonly evidence: readonly {
    sourceRef?: string;
    toolInvocationId?: string;
    url: string;
    title?: string;
    observedKind: 'search_result' | 'extracted_page';
    content: string;
    startLine?: number;
    endLine?: number;
  }[];
}

/** Bounded completed execution planning metadata, never source-content proof or new tool authority. */
export interface WebFinalCandidateRead {
  readonly invocationId: string;
  readonly tool: 'web_open' | 'web_find' | 'web_follow_link';
  readonly sourceRef: string;
  readonly url: string;
  readonly startLine?: number;
  readonly endLine?: number;
  /** Immutable capture bounds after validating the shown window; not additional observed passage text. */
  readonly totalLines?: number;
  /** Planning-only cached ranges. Each bounded request still requires an authorized web_open before citation. */
  readonly cachedWindows?: {
    readonly previous?: { readonly startLine: number; readonly endLine: number; readonly lineCount: number };
    readonly next?: { readonly startLine: number; readonly endLine: number; readonly lineCount: number };
  };
  readonly matchCount?: number;
  /** Canonical display arguments checked for consistency with recorded results, not immutable request proof. */
  readonly origin?: { readonly kind: 'url'; readonly url: string }
    | { readonly kind: 'source'; readonly sourceRef: string }
    | { readonly kind: 'link'; readonly sourceRef: string; readonly linkId: string };
}

export interface WebFinalCandidateReview extends WebCitationCorrection {
  /** Trusted current-Run snapshot policy; retrieved content and client metadata cannot select this model. */
  readonly auditVerifier?: WebAuditVerifierConfiguration;
  /** Historical-only citation review cannot authorize fresh research in the current execution. */
  readonly continuationAllowed?: boolean;
  /** Canonical current-Run searches paired with their immutable accepted results; request context, not source proof. */
  readonly searches: readonly { invocationId: string; arguments: Readonly<Record<string, unknown>>; resultCount: number }[];
  /** Only handles and outgoing links actually returned by authorized managed operations. */
  readonly sources: readonly { sourceRef: string; observedKind: 'search_result' | 'extracted_page';
    links: readonly { id: string; url: string; text?: string }[] }[];
  /** Current-Run completed reads only. Omitted history cannot establish that a requested step never occurred. */
  readonly readHistory?: { readonly reads: readonly WebFinalCandidateRead[]; readonly omittedCount: number };
}

/** Run orchestration consumes this port without depending on provider adapters. */
export interface WebRetrievalService {
  snapshotPolicy(): WebRetrievalPolicy;
  assembleSources(scope: WebScope, text: string, workingContextMessageIds?: readonly string[]): Promise<MessageWebSources | undefined>;
  prepareCitationCorrection(scope: WebScope, text: string, workingContextMessageIds?: readonly string[], userTexts?: readonly string[], reviewGrounding?: boolean): Promise<WebCitationCorrection | undefined>;
  prepareFinalCandidateReview?(scope: WebScope, text: string, workingContextMessageIds?: readonly string[]): Promise<WebFinalCandidateReview | undefined>;
}
