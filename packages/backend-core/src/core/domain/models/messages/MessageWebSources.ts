/** Sources observed by trusted retrieval tools for one saved assistant answer. */
export interface MessageWebSource {
  sourceRef: string;
  toolInvocationId: string;
  url: string;
  title?: string;
  /** Optional provider-supplied decoration; clients may fall back to a globe. */
  faviconUrl?: string;
  observedKind: 'search_result' | 'extracted_page';
  observedAt: string;
  citedInAnswer: boolean;
}

export interface MessageWebSources {
  version: 1;
  entries: MessageWebSource[];
}
