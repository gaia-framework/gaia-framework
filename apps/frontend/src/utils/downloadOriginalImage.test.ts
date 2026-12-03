import { describe, expect, it, vi } from 'vitest';
import { readOriginalImage } from './downloadOriginalImage';

describe('original image download', () => {
  it.each([false, true])('aborts a blocked body read even when source cleanup is slow=%s', async slowCleanup => {
    const cancel = vi.fn(() => slowCleanup ? new Promise<void>(() => undefined) : undefined);
    const response = new Response(new ReadableStream({
      start(stream) { stream.enqueue(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])); }, cancel,
    }));
    const controller = new AbortController();
    const promise = readOriginalImage(response, 'image.png', controller.signal);
    const rejection = expect(promise).rejects.toMatchObject({ name: 'AbortError' });
    await Promise.resolve();
    controller.abort();
    await rejection;
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(response.body?.locked).toBe(false);
  });
  it.each([
    ['png', [137, 80, 78, 71, 13, 10, 26, 10]],
    ['jpeg', [255, 216, 255, 224]],
    ['webp', [...'RIFFxxxxWEBP'].map(c => c.charCodeAt(0))],
    ['gif', [...'GIF89a'].map(c => c.charCodeAt(0))],
  ] as const)('preserves %s original bytes and extension', async (format, values) => {
    const bytes = new Uint8Array(values);
    const response = new Response(bytes, { headers: { 'content-type': `image/${format}` } });
    const signal = new AbortController().signal;
    const result = await readOriginalImage(response, 'edited.wrong', signal);
    expect(new Uint8Array(await result.blob.arrayBuffer())).toEqual(bytes);
    expect(result.blob.type).toBe(`image/${format}`);
    expect(result.fileName).toBe(`edited.${format === 'jpeg' ? 'jpg' : format}`);
  });
  it('accepts the GIF87a signature without changing the original bytes', async () => {
    const bytes = new Uint8Array([...'GIF87a'].map(c => c.charCodeAt(0)));
    const result = await readOriginalImage(new Response(bytes, { headers: { 'content-type': 'image/gif' } }),
      'animation.png', new AbortController().signal);
    expect(new Uint8Array(await result.blob.arrayBuffer())).toEqual(bytes);
    expect(result.blob.type).toBe('image/gif');
    expect(result.fileName).toBe('animation.gif');
  });
  it('rejects unsupported content and excessive declared size', async () => {
    for (const response of [new Response('<html>not image</html>'),
      new Response('', { headers: { 'content-length': String(41 * 1024 * 1024) } })]) {
      await expect(readOriginalImage(response, 'image.png', new AbortController().signal)).rejects.toThrow();
    }
  });
  it('bounds streaming responses with no Content-Length', async () => {
    const cancel = vi.fn();
    const response = new Response(new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(40 * 1024 * 1024 + 1)); }, cancel,
    }));
    await expect(readOriginalImage(response, 'image.png', new AbortController().signal)).rejects.toThrow('limit');
    expect(cancel).toHaveBeenCalledOnce();
  });
  it('rejects a mismatched MIME type and cancellation', async () => {
    const response = () => new Response(new Uint8Array([255,216,255]), { headers: { 'content-type': 'image/png' } });
    await expect(readOriginalImage(response(), 'image.png', new AbortController().signal)).rejects.toThrow('mismatch');
    const controller = new AbortController();

    controller.abort();

    await expect(readOriginalImage(response(), 'image.png', controller.signal)).rejects.toThrow();
  });
});
