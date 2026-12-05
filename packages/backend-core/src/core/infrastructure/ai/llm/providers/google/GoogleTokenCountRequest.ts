import type { Content, CountTokensParameters, GenerateContentConfig, Tool } from '@google/genai';

export interface GoogleTokenCountOptions {
  readonly instructions?: string | null;
  readonly tools?: readonly Tool[];
  readonly responseJsonSchema?: GenerateContentConfig['responseJsonSchema'];
}

/** Developer API supports full requests through REST even when the SDK config rejects them. */
export function buildGoogleTokenCountRequest(
  model: string,
  contents: readonly Content[],
  options: GoogleTokenCountOptions = {},
  signal?: AbortSignal,
  provider: 'google' | 'vertex' = 'google',
): CountTokensParameters {
  if (provider === 'vertex') {
    return {
      model, contents: [...contents],
      config: {
        abortSignal: signal,
        systemInstruction: options.instructions || undefined,
        tools: options.tools?.length ? [...options.tools] : undefined,
        generationConfig: options.responseJsonSchema === undefined ? undefined : {
          responseMimeType: 'application/json', responseJsonSchema: options.responseJsonSchema,
        },
      },
    };
  }
  const generateContentRequest = {
    model: model.startsWith('models/') ? model : `models/${model}`,
    contents: [...contents],
    ...(options.instructions ? { systemInstruction: { role: 'user', parts: [{ text: options.instructions }] } } : {}),
    ...(options.tools?.length ? { tools: [...options.tools] } : {}),
    ...(options.responseJsonSchema !== undefined ? { generationConfig: {
      responseMimeType: 'application/json', responseJsonSchema: options.responseJsonSchema,
    } } : {}),
  };

  return {
    model,
    // The SDK validates nonempty contents before merging extraBody. Remove this placeholder on the wire.
    contents: [{ role: 'user', parts: [{ text: 'Token count envelope' }] }],
    config: {
      abortSignal: signal,
      httpOptions: { extraBody: { contents: undefined, generateContentRequest } },
    },
  };
}
