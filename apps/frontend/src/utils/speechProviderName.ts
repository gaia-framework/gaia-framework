const providerNames: Record<string, string> = {
  azure: 'Azure Speech',
  cohere: 'Cohere',
  elevenlabs: 'ElevenLabs',
  google: 'Google Gemini',
  groq: 'Groq',
  meta: 'Meta',
  minimax: 'MiniMax',
  openai: 'OpenAI',
  empero: 'Empero',
  togetherai: 'Together AI',
  vertex: 'Vertex AI',
};

export function speechProviderName(id: string): string {
  return providerNames[id] ?? id;
}
