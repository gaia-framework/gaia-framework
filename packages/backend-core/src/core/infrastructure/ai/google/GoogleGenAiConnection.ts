import { GoogleGenAI, type GoogleGenAIOptions } from '@google/genai';
import type { ConfigService } from '@gaia-framework/config';

export type GoogleGenAiProvider = 'google' | 'vertex';

export type GoogleGenAiConnection =
  | { readonly kind: 'developer'; readonly apiKey: string }
  | { readonly kind: 'vertex'; readonly project: string; readonly location: string; readonly stagingBucket?: string };

export function googleGenAiConnection(
  config: Pick<ConfigService, 'getOptionalString'>,
  provider: GoogleGenAiProvider,
): GoogleGenAiConnection {
  if (provider === 'google') {
    const apiKey = config.getOptionalString('ai.llm.providers.google.apiKey')?.trim();
    if (!apiKey) throw new Error('Google Gemini requires a Developer API key.');

    return { kind: 'developer', apiKey };
  }

  const project = config.getOptionalString('ai.vertex.project')?.trim();
  const location = config.getOptionalString('ai.vertex.location')?.trim();
  if (!project || !location) throw new Error('Vertex AI requires a Google Cloud project and location.');

  return { kind: 'vertex', project, location, stagingBucket: config.getOptionalString('ai.vertex.stagingBucket')?.trim() || undefined };
}

export function createGoogleGenAiClient(
  connection: GoogleGenAiConnection,
  options?: Pick<GoogleGenAIOptions, 'httpOptions'>,
): GoogleGenAI {
  // Explicit selection lets both routes coexist even when the SDK's environment flags are set.
  return new GoogleGenAI(connection.kind === 'developer'
    ? { ...options, enterprise: false, apiKey: connection.apiKey }
    : { ...options, enterprise: true, project: connection.project, location: connection.location });
}
