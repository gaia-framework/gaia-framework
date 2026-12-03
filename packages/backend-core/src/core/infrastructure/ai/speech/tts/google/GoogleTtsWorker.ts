import { GoogleGenAI } from '@google/genai';
import { parentPort, workerData } from 'node:worker_threads';
import {
  boundedGoogleResponse,
  normalizeGoogleTtsError,
  parseGoogleTtsResponse,
  type googleTtsRequest,
} from './GoogleTtsProtocol.js';
import type { SpeechSynthesisError } from '../../../../../domain/errors/SpeechSynthesisError.js';

const { apiKey, request } = workerData as {
  apiKey: string;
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
  const client = new GoogleGenAI({
    apiKey,
    httpOptions: { apiVersion: 'v1beta', timeout: 120_000 },
  });

  const response = await client.interactions.create(request, { timeout: 120_000, maxRetries: 0 });
  const audio = parseGoogleTtsResponse(response, request.model);

  parentPort!.postMessage({ audio });
} catch (error) {
  parentPort!.postMessage({
    category: (boundedFailure ?? normalizeGoogleTtsError(error)).category,
  });
}
