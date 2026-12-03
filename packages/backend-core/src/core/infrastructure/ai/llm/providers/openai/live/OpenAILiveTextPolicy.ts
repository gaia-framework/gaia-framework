import { injectable } from 'inversify';
import { countLiveTextTokens, truncateLiveText } from './OpenAILiveTextEncoding.js';
import type { VoiceTextPolicy } from '../../../../../../domain/ports/speech/VoiceTextPolicy.js';
import { loadLiveConversationInstructions, loadLiveTaskInstructions } from '../../../../../prompts/GaiaPromptTemplateLoader.js';

@injectable()
export class OpenAILiveTextPolicy implements VoiceTextPolicy {
  readonly instructions = loadLiveConversationInstructions();
  readonly taskInstructions = loadLiveTaskInstructions();

  count(text: string): number {
    return countLiveTextTokens(text);
  }

  truncate(text: string, tokens: number): string {
    return truncateLiveText(text, tokens);
  }
}
