import { createAIExecutionFailure } from '../../../../errors/AIExecutionFailure.js';

export interface WebAuditEvidenceSpan {
  readonly id: string;
  readonly text: string;
  readonly sourceRef?: string;
  readonly url?: string;
  readonly observedKind?: 'search_result' | 'extracted_page';
  readonly contextIndex?: number;
}

export interface WebAuditEvidenceSource {
  readonly sourceKey: string;
  readonly sourceRef: string;
  readonly url: string;
  readonly observedKind: 'search_result' | 'extracted_page';
}

type CompactEvidenceSpan = Omit<WebAuditEvidenceSpan, 'sourceRef' | 'url' | 'observedKind'> & { readonly sourceKey: string };
type CompleteEvidenceSource = Omit<WebAuditEvidenceSource, 'sourceKey'>;

/** Source keys compact private transport only; original span handles remain the authority. */
export function projectWebAuditEvidence(spans: readonly WebAuditEvidenceSpan[]): {
  evidenceSpans: (WebAuditEvidenceSpan | CompactEvidenceSpan)[];
  evidenceSources: WebAuditEvidenceSource[];
} {
  if (!Array.isArray(spans) || spans.length > 200) throw createAIExecutionFailure('web_citation_unverified');

  const evidenceSources: WebAuditEvidenceSource[] = [];
  const sources = new Map<string, string>();
  const evidenceSpans = spans.map(span => {
    const identity = completeSource(span);

    if (!identity) return { ...span };

    const key = JSON.stringify([identity.sourceRef, identity.url, identity.observedKind]);
    let sourceKey = sources.get(key);

    if (!sourceKey) {
      sourceKey = `source_${evidenceSources.length + 1}`;
      sources.set(key, sourceKey);
      evidenceSources.push({ sourceKey, ...identity });
    }

    const { sourceRef: _sourceRef, url: _url, observedKind: _observedKind, ...body } = span;

    return { ...body, sourceKey };
  });

  return { evidenceSpans, evidenceSources };
}

function completeSource(span: WebAuditEvidenceSpan): CompleteEvidenceSource | undefined {
  if (typeof span.sourceRef !== 'string' || !span.sourceRef.trim() || typeof span.url !== 'string' || !span.url.trim()
    || (span.observedKind !== 'search_result' && span.observedKind !== 'extracted_page')) return undefined;

  return { sourceRef: span.sourceRef, url: span.url, observedKind: span.observedKind };
}
