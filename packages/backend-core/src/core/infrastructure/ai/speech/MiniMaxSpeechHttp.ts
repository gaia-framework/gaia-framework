import { ConfigService } from '@gaia-framework/config';
import { z } from 'zod';
import { SpeechSynthesisError } from '../../../domain/errors/SpeechSynthesisError.js';

export function miniMaxSpeechKey(config: ConfigService) {
  return config.getOptionalBoolean('ai.speech.providers.minimax.enabled')
    ? config.getOptionalString('ai.speech.providers.minimax.apiKey')?.trim()
    : undefined;
}

export function miniMaxSpeechUrl(config: ConfigService, path: string) {
  const base =
    config.getOptionalString('ai.speech.providers.minimax.apiUrl') ?? 'https://api.minimax.io/v1';
  const url = URL.parse(base);
  if (
    !url ||
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    /[?#]/.test(url.href) ||
    !/\/v1\/?$/.test(url.pathname)
  ) {
    throw new SpeechSynthesisError('configuration');
  }

  url.pathname = url.pathname.replace(/\/+$/, '') + '/' + path;

  return url.href;
}

const envelope = z.object({ base_resp: z.object({ status_code: z.number().int() }) });

function providerFailure(code: number) {
  switch (code) {
    case 401:
    case 403:
    case 1004:
    case 2049:
      return new SpeechSynthesisError('access');
    case 402:
    case 429:
    case 1002:
    case 1008:
      return new SpeechSynthesisError('quota');
    case 400:
    case 2013:
      return new SpeechSynthesisError('validation');
    case 1026:
      return new SpeechSynthesisError('moderation');
  }

  return new SpeechSynthesisError('transport');
}

/** Speech, cloning and file endpoints can return an error inside a successful HTTP response. */
export async function miniMaxSpeechPost(
  config: ConfigService,
  path: string,
  body: FormData | string,
  signal: AbortSignal,
  limit = 1_048_576,
): Promise<unknown> {
  const key = miniMaxSpeechKey(config);
  if (!key) {
    throw new SpeechSynthesisError('configuration');
  }

  try {
    const response = await fetch(miniMaxSpeechUrl(config, path), {
      method: 'POST',
      redirect: 'error',
      signal,
      body,
      headers: {
        Authorization: 'Bearer ' + key,
        ...(typeof body === 'string' && { 'Content-Type': 'application/json' }),
      },
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw providerFailure(response.status);
    }

    let size = 0;
    const chunks: Uint8Array[] = [];
    for await (const chunk of response.body) {
      size += chunk.length;

      if (size > limit) {
        throw new SpeechSynthesisError('invalid_output');
      }

      chunks.push(chunk);
    }

    const data: unknown = JSON.parse(
      Buffer.concat(chunks, size).toString('utf8'),
      (name: string, value: unknown, context?: { source?: string }) =>
        name === 'file_id' && typeof value === 'number'
          ? (context?.source ?? String(value))
          : value,
    );
    const parsed = envelope.safeParse(data);
    if (!parsed.success) {
      throw new SpeechSynthesisError('invalid_output');
    }

    const code = parsed.data.base_resp.status_code;
    // Delete Voice can confirm an expired or previously deleted ID with "voice id not exist".
    const alreadyDeleted = path === 'delete_voice' && code === 2054;
    if (code !== 0 && !alreadyDeleted) {
      throw providerFailure(code);
    }

    return data;
  } catch (cause) {
    if (cause instanceof SpeechSynthesisError) {
      throw cause;
    }

    if (cause instanceof SyntaxError) {
      throw new SpeechSynthesisError('invalid_output');
    }

    if (signal.aborted) {
      throw new SpeechSynthesisError(
        signal.reason?.name === 'TimeoutError' ? 'timeout' : 'cancelled',
      );
    }

    throw new SpeechSynthesisError('transport');
  }
}
