import type { Content, Part } from '@google/genai';

const jpegPrefix = 'data:image/jpeg;base64,';

/**
 * Convert authorized Code screenshots only at dispatch. Durable continuations and
 * tool-result projection must keep the original result, including for idless calls.
 */
export function withBrowserScreenshots(messages: readonly Content[]): readonly Content[] {
  let prepared: Content[] | undefined;

  messages.forEach((message, index) => {
    if (message.role !== 'user' || !message.parts) return;

    const original = message.parts;
    let parts: Part[] | undefined;

    original.forEach((part, position) => {
      const call = part.functionResponse;
      if (call?.name !== 'code_browser' || call.parts || !call.response || 'error' in call.response) return;

      const output = call.response.output;
      if (!Array.isArray(output) || output.length !== 1 || output[0]?.type !== 'input_image') return;

      const url: unknown = output[0].image_url;
      if (typeof url !== 'string' || !url.startsWith(jpegPrefix + '/9j/')) return;

      const data = url.slice(jpegPrefix.length);
      if (data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return;

      const displayName = `browser-${index}-${position}.jpg`;
      parts ??= original.slice();
      parts[position] = {
        ...part,
        functionResponse: {
          ...call,
          response: { ...call.response, output: { $ref: displayName } },
          parts: [{ inlineData: { mimeType: 'image/jpeg', data, displayName } }],
        },
      };
    });

    if (!parts) return;

    prepared ??= messages.slice();
    prepared[index] = { ...message, parts };
  });

  return prepared ?? messages;
}
