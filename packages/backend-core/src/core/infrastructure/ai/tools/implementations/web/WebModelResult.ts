/** Only the model's navigation view is compacted; accepted captures and observations retain canonical URLs. */
export function projectWebModelResult(value: unknown): unknown {
  if (!isRecord(value) || value.resultType !== 'opened_page' || !Array.isArray(value.links)) return value;

  const links = value.links.map(link => isRecord(link) && typeof link.id === 'string' && typeof link.url === 'string'
    ? { id: link.id, text: typeof link.text === 'string' && link.text.trim() ? link.text : link.url } : link);

  return { ...value, links,
    linkNavigation: 'Outgoing links expose recorded IDs and labels only. Use web_follow_link with this sourceRef and linkId; the server resolves the canonical target URL. Linked content has not been read.' };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
