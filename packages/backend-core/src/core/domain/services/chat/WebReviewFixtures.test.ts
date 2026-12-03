import type { LLMResponseOptions } from '../../ports/ai/llm/LLMProvider.js';
import type { Message, MessageContentInput } from '../../models/messages/Message.js';
import { parseWebReviewJson } from '../web/review/WebGroundingReviewPolicy.js';

/** Existing model fixtures classify their non-publication tasks; specific regressions supply explicit declarations. */
export function withFixtureRequestEvidence(message: Message<MessageContentInput>, options: LLMResponseOptions): Message<MessageContentInput> {
  try {
    const payload = JSON.parse(options.messages[0].content.flatMap(item => item.type === 'text' ? [item.text] : []).join(''));

    if (!Array.isArray(payload.requestSpans) || Object.hasOwn(payload, 'draftSpans')) return message;

    return { ...message, content: message.content.map(item => item.type === 'text'
        ? { ...item, text: fixtureDecision(item.text, payload.requestSpans) } : item) };
  } catch { return message; }
}

function fixtureDecision(text: string, spans: readonly { requestSpanId: string }[]): string {
  parseWebReviewJson(text);

  const value = JSON.parse(text);
  const decision = value.decision ?? value;

  if (!['final', 'limitation', 'continue'].includes(decision.kind) || Object.hasOwn(decision, 'requestEvidence')) return text;

  decision.requestEvidence = Object.fromEntries(spans.map(span => [span.requestSpanId, 'other']));

  return JSON.stringify(value);
}
