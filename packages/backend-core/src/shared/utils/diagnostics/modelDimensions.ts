const providers = new Set([
  'abliteration', 'alibaba', 'amazon', 'anthropic', 'azure', 'cerebras', 'cloudflare', 'cohere',
  'bfl', 'ideogram', 'sand-ai', 'vidu',
  'deepseek', 'empero', 'fireworks', 'foundry-local', 'google', 'groq', 'huggingface', 'lmstudio',
  'meta', 'minimax', 'mistral', 'nvidia', 'ollama', 'ollama-cloud', 'openai', 'opencode',
  'openrouter', 'perplexity', 'requesty', 'silkcompute', 'togetherai', 'vertex', 'xai', 'zai',
]);
const providerNames = new Map([
  ['amazon', 'aws.bedrock'], ['google', 'gcp.gen_ai'], ['vertex', 'gcp.vertex_ai'], ['azure', 'azure.ai.inference'],
]);
const modelFamilies = /(?:^|[/.])(?:meta-)?(gpt|claude|gemini|glm|llama|mistral|qwen|grok|gemma|deepseek|minimax|command|muse|lyria|veo|sora|flux|magi|seedance|viduq|imagen|wan|happywan|ideogram)(?:[-.\d]|$)/i;

/** Reduce aliases, arbitrary deployment names and model IDs to bounded metric dimensions. */
export function modelDimensions(model: string) {
  const route = model.split('/', 1)[0];
  const provider = providers.has(route) ? providerNames.get(route) ?? route : 'other';
  const family = modelFamilies.exec(model.slice(model.indexOf('/') + 1, 192))?.[1].toLowerCase() ?? 'other';

  return { provider, family };
}
