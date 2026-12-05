const gatewayLabels = new Map([
  ['alibaba', 'Alibaba Cloud'],
  ['huggingface', 'Hugging Face'],
  ['minimax', 'MiniMax'],
  ['ollama-cloud', 'Ollama Cloud'],
  ['opencode', 'OpenCode'],
  ['perplexity', 'Perplexity'],
  ['requesty', 'Requesty'],
  ['togetherai', 'Together AI'],
  ['amazon', 'Amazon Bedrock'],
]);

export function hostedModelRouteLabel(model?: string | null): string | undefined {
  if (!model) return undefined;

  const separator = model.indexOf('/');

  return separator > 0 ? gatewayLabels.get(model.slice(0, separator)) : undefined;
}
