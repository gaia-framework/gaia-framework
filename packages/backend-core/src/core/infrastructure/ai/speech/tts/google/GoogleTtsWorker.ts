import { createGoogleGenAiClient, type GoogleGenAiConnection } from '../../../google/GoogleGenAiConnection.js';
import { Modality } from '@google/genai';
import { parentPort, workerData } from 'node:worker_threads';
import {
  boundedGoogleResponse,
  decodeGoogleTtsAudio,
  normalizeGoogleTtsError,
  parseGoogleTtsResponse,
  type googleTtsRequest,
} from './GoogleTtsProtocol.js';
import { SpeechSynthesisError } from '../../../../../domain/errors/SpeechSynthesisError.js';

const { connection, request } = workerData as {
  connection: GoogleGenAiConnection;
  request: ReturnType<typeof googleTtsRequest>;
};

const originalFetch = globalThis.fetch;
let boundedFailure: SpeechSynthesisError | undefined;

// Interactions has no public per-client fetch hook. This worker owns the
// override and its lifetime; other providers and requests keep their original fetch.
globalThis.fetch = async (...args: Parameters<typeof fetch>) => {
  try {
    return await boundedGoogleResponse(await originalFetch(...args));
  } catch (error) {
    boundedFailure = normalizeGoogleTtsError(error);
    throw boundedFailure;
  }
};

try {
  const client = createGoogleGenAiClient(connection, {
    httpOptions: { apiVersion: connection.kind === 'vertex' ? 'v1' : 'v1beta', timeout: 120_000, retryOptions: { attempts: 1 } },
  });
  let audio: Buffer;
  if (connection.kind === 'vertex') {
    const { text, annotations } = request.input[0].content[0];

    const response = await client.models.generateContent({
      model: request.model,
      contents: [{ role: 'user', parts: [{ text, ...(annotations && { speechMetadata: { style: annotations[0].style } }) }] }],
      config: { responseModalities: [Modality.AUDIO], speechConfig: { voiceConfig: { voice: request.generation_config.speech_config[0].voice } } },
    });
    const audioParts = response.candidates?.[0]?.content?.parts?.flatMap(part => part.inlineData ? [part.inlineData] : []);
    if (audioParts?.length !== 1) throw new SpeechSynthesisError('invalid_output');

    audio = decodeGoogleTtsAudio(audioParts[0].data, audioParts[0].mimeType);
  } else {
    const response = await client.interactions.create(request, { timeout: 120_000, maxRetries: 0 });
    audio = parseGoogleTtsResponse(response, request.model);
  }

  parentPort!.postMessage({ audio });
} catch (error) {
  parentPort!.postMessage({
    category: (boundedFailure ?? normalizeGoogleTtsError(error)).category,
  });
}
