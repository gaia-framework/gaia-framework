/** Inspect the effective provider tool definitions, never merely requested references. */
export function hasMediaRetrievalTools(tools: unknown): boolean {
  if (!Array.isArray(tools)) return false;

  const names = new Set(tools.flatMap(toolNames));

  return names.has('run_media_list') && names.has('run_media_read');
}

function toolNames(value: unknown): string[] {
  if (!value || typeof value !== 'object') return [];

  const tool = value as Record<string, unknown>;

  if (Array.isArray(tool.functionDeclarations)) {
    return tool.functionDeclarations.flatMap(declaration => namedFunction(declaration));
  }
  if (tool.type === 'function') return namedFunction(tool.function ?? tool);
  // Anthropic function definitions carry an input_schema rather than a type.
  if ('input_schema' in tool) return namedFunction(tool);

  return [];
}

function namedFunction(value: unknown): string[] {
  return value && typeof value === 'object' && 'name' in value && typeof value.name === 'string' ? [value.name] : [];
}
