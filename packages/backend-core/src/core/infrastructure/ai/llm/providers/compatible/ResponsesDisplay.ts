import type { Responses } from 'openai/resources/responses/responses.js';

// Keep original reasoning items and IDs for tool replay. GAIA's display pipeline consumes summaries.
export function displayReasoningText(output: Responses.ResponseOutputItem[]): Responses.ResponseOutputItem[] {
  return output.map(item => item.type === 'reasoning' && !item.summary?.length && item.content?.length
    ? { ...item, summary: item.content.map(part => ({ type: 'summary_text', text: part.text })) }
    : item);
}

export function displayReasoningEvent(event: Responses.ResponseStreamEvent): Responses.ResponseStreamEvent {
  if (event.type === 'response.reasoning_text.delta') {
    return { ...event, type: 'response.reasoning_summary_text.delta', summary_index: event.content_index };
  }
  if (event.type === 'response.reasoning_text.done') {
    return { ...event, type: 'response.reasoning_summary_text.done', summary_index: event.content_index };
  }
  return event;
}
