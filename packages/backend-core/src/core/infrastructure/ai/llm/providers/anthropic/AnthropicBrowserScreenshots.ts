import type Anthropic from '@anthropic-ai/sdk';

type Message = Anthropic.Messages.MessageParam;
const jpegPrefix = 'data:image/jpeg;base64,';

/** Keep checkpoint and approval history in its original format. Convert only at the provider boundary. */
export function withBrowserScreenshots(messages: readonly Message[]): readonly Message[] {
  let prepared: Message[] | undefined;

  messages.forEach((message, index) => {
    if (message.role !== 'user' || !Array.isArray(message.content)) return;

    const previous = messages[index - 1];
    if (previous?.role !== 'assistant' || !Array.isArray(previous.content)) return;

    // Claude requires results immediately after the corresponding assistant tool-use turn.
    let calls: Set<string> | undefined;
    for (const call of previous.content) {
      if (call.type === 'tool_use' && call.name === 'code_browser') {
        calls ??= new Set();
        calls.add(call.id);
      }
    }
    if (!calls) return;

    const original = message.content;
    let blocks: Anthropic.Messages.ContentBlockParam[] | undefined;

    original.forEach((block, position) => {
      if (block.type !== 'tool_result' || block.is_error || typeof block.content !== 'string') return;
      if (!calls.has(block.tool_use_id)) return;

      const image = screenshot(block.content);
      if (!image) return;

      blocks ??= original.slice();
      blocks[position] = { ...block, content: [image] };
    });

    if (!blocks) return;

    prepared ??= messages.slice();
    prepared[index] = { ...message, content: blocks };
  });

  return prepared ?? messages;
}

function screenshot(content: string): Anthropic.Messages.ImageBlockParam | undefined {
  if (!content.startsWith('[')) return;

  let output: unknown;
  try {
    output = JSON.parse(content);
  } catch {
    return;
  }

  if (!Array.isArray(output) || output.length !== 1 || output[0]?.type !== 'input_image') return;

  const url: unknown = output[0].image_url;
  if (typeof url !== 'string' || !url.startsWith(jpegPrefix + '/9j/')) return;

  const data = url.slice(jpegPrefix.length);
  if (data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return;

  return { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } };
}
