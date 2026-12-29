export function querySuffix(query: string): string {
  return query ? `?${query}` : "";
}
