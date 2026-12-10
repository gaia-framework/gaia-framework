// Observes only the planted fact in a disposable fixture. Never log real history, audio or credentials.
import { OpenAILiveMediaProvider } from '../../../build/src/core/infrastructure/ai/llm/providers/openai/live/OpenAILiveMediaProvider.js';
const connect = OpenAILiveMediaProvider.prototype.connect;
OpenAILiveMediaProvider.prototype.connect = function(input, receive) {
  const found = input.history.some(item => /fictional telescope in my garden is named/i.test(item.text));
  console.log('Fixture voice memory ' + JSON.stringify({ entries: input.history.length, planted: found }));
  return connect.call(this, input, receive);
};

import { VoiceTaskIntentResolver } from '../../../build/src/core/application/services/voice/review/VoiceTaskIntentResolver.js';
const resolveIntent = VoiceTaskIntentResolver.prototype.resolve;
VoiceTaskIntentResolver.prototype.resolve = async function(...args) {
  const result = await resolveIntent.apply(this, args);
  console.log('Fixture intake ' + JSON.stringify({ action: result.action, prepared: !!result.preparedMemoryReply,
    answeredWithFixtureName: /gardenia|magnolia|camellia/i.test(result.spokenReply ?? '') }));
  return result;
};

import { OpenAILLMProvider } from '../../../build/src/core/infrastructure/ai/llm/providers/openai/OpenAILLMProvider.js';
const getResponse = OpenAILLMProvider.prototype.getResponse;
OpenAILLMProvider.prototype.getResponse = function(options) {
  if (options.instructions?.includes('final user message for spoken playback')) {
    const body = JSON.stringify(options.messages);
    console.log('Fixture intake ' + JSON.stringify({ hasReference: /gardenia|magnolia|camellia/i.test(body),
      hasQuestion: /name of my fictional garden telescope/i.test(body), messageCount: options.messages.length }));
  }
  return getResponse.call(this, options);
};
