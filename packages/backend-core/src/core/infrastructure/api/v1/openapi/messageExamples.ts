/** Synthetic saved message shared by history, result, recovery and SSE contracts. */
export const savedWebMessageExample = {
  id: 'message-2',
  role: 'assistant' as const,
  conversationId: 'conversation-1',
  content: [{ type: 'text' as const, text: '[Documentation](https://example.org/documentation)' }],
  webSources: {
    version: 1 as const,
    entries: [{
      sourceRef: 'capture-1',
      toolInvocationId: 'invocation-1',
      url: 'https://example.org/documentation',
      title: 'Documentation',
      faviconUrl: 'https://example.org/favicon.ico',
      observedKind: 'extracted_page' as const,
      observedAt: '2026-10-25T12:00:00.000Z',
      citedInAnswer: true,
    }],
  },
};
