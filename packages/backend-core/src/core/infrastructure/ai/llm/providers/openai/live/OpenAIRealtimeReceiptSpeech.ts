import type OpenAI from 'openai';
import { OpenAIRealtimeWS } from 'openai/realtime/ws';

export const maxReceiptAudioBytes = 30_000 * 48; // 30 seconds of 24 kHz mono PCM16.

/** Generate a single out-of-conversation receipt. The caller verifies the returned samples before playback. */
export async function synthesizeRealtimeReceipt(client: OpenAI, voice: string, text: string, owner: AbortSignal): Promise<Buffer> {
  const signal = AbortSignal.any([owner, AbortSignal.timeout(12_000)]);
  signal.throwIfAborted();
  const ws = await OpenAIRealtimeWS.create(client, {
    model: 'gpt-realtime-2.1-mini',
    options: {
      handshakeTimeout: 4000, maxPayload: maxReceiptAudioBytes * 2,
      headers: {
        ...(client.organization && { 'OpenAI-Organization': client.organization }),
        ...(client.project && { 'OpenAI-Project': client.project })
      }
    }
  });
  let onAbort: (() => void) | undefined;
  try {
    return await new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = [];
      let bytes = 0;
      let completeAudio = false;
      onAbort = () => reject(signal.reason);
      ws.on('error', reject);
      ws.socket.once('close', () => reject(new Error('Receipt connection closed')));
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) {
        onAbort();
        return;
      }
      ws.once('session.created', () => ws.send({
        type: 'response.create',
        response: {
          conversation: 'none', output_modalities: ['audio'], tools: [],
          audio: { output: { voice, format: { type: 'audio/pcm', rate: 24000 } } },
          instructions: 'Read the supplied text aloud verbatim once. Preserve its language, numbers, and modifiers. Do not add any words.',
          input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text }] }]
        }
      }));
      ws.on('response.output_audio.delta', event => {
        if (typeof event.delta !== 'string') {
          reject(new Error('Invalid receipt audio delta'));
          return;
        }

        const chunk = Buffer.from(event.delta, 'base64');
        bytes += chunk.length;
        if (bytes > maxReceiptAudioBytes) {
          reject(new Error('Invalid receipt audio delta'));
          return;
        }

        if (chunk.length) {
          completeAudio = false;
          chunks.push(chunk);
        }
      });
      ws.on('response.output_audio.done', () => { completeAudio = true; });
      ws.on('response.done', ({ response }) => {
        if (response?.status !== 'completed' || !completeAudio || !bytes || bytes > maxReceiptAudioBytes || bytes % 2) {
          reject(new Error('Incomplete receipt audio'));
          return;
        }
        resolve(Buffer.concat(chunks, bytes));
      });
    });
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort);
    ws.close();
  }
}
