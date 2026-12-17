import assert from 'node:assert/strict';
import sharp from 'sharp';
import { animatedGifFixture } from './AnimatedGifFixture.test-support.js';
import { animatedPngBase64 } from './AnimatedPngFixture.test-support.js';
import { decodeImageOutput, boundedImageFetch, validateImageOutputBytes } from './ImageOutputBytes.js';

describe('Bounded image output validation', () => {
  const invalid = () => new Error('Invalid output');
  for (const format of ['png', 'jpeg', 'webp'] as const) it('preserves valid ' + format + ' including alpha', async () => {
    const bytes = await sharp({ create: { width: 16, height: 16, channels: 4, background: '#00000000' } }).toFormat(format).toBuffer();
    const output = await decodeImageOutput(bytes.toString('base64'), format, invalid);

    assert.deepEqual(output.data, bytes);
    assert.equal(output.mimeType, 'image/' + format);

    if (format !== 'jpeg') {
      assert.equal((await sharp(output.data).metadata()).hasAlpha, true);
    }
    await assert.rejects(decodeImageOutput(bytes.subarray(0, Math.floor(bytes.length / 2)).toString('base64'), format, invalid));
  });
  it('rejects animated PNGs returned as static images in binary and base64 responses', async () => {
    const bytes = Buffer.from(animatedPngBase64, 'base64');
    await assert.rejects(validateImageOutputBytes(bytes, 'png', invalid), /Invalid output/);
    await assert.rejects(decodeImageOutput(animatedPngBase64, 'png', invalid), /Invalid output/);
  });
  it('validates every animated GIF frame while preserving the original bytes', async () => {
    const bytes = await animatedGifFixture([80, 120]);
    const output = await decodeImageOutput(bytes.toString('base64'), 'gif', invalid);
    assert.deepEqual(output, { data: bytes, mimeType: 'image/gif' });
    const metadata = await sharp(output.data, { animated: true }).metadata();
    assert.equal(metadata.pages, 2);
    assert.deepEqual(metadata.delay, [80, 120]);
    await assert.rejects(decodeImageOutput(bytes.subarray(0, Math.floor(bytes.length / 2)).toString('base64'), 'gif', invalid));
    const stillGif = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'blue' } }).gif().toBuffer();
    await assert.rejects(decodeImageOutput(stillGif.toString('base64'), 'gif', invalid));
  });
  it('rejects format confusion and oversize encoded output', async () => {
    const bytes = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'blue' } }).png().toBuffer();
    await assert.rejects(decodeImageOutput(bytes.toString('base64'), 'jpeg', invalid));
    await assert.rejects(decodeImageOutput('A'.repeat(28_000_004), 'png', invalid));
    await assert.rejects(decodeImageOutput('AAAA PRIVATE', 'png', invalid));
  });
  it('cancels an oversized response stream at the byte ceiling', async () => {
    let cancelled = false;
    const fetcher = boundedImageFetch(invalid, async () => new Response(new ReadableStream({
      pull(controller) { controller.enqueue(new Uint8Array(8_000_000)); },
      cancel() { cancelled = true; },
    })));
    await assert.rejects((await fetcher('https://example.invalid')).arrayBuffer());
    await new Promise(resolve => setTimeout(resolve, 0));
    assert(cancelled);
  });

  it('allows an explicit batch budget and still caps each response and provider error', async () => {
    // Reuse the same block so this exercises the real stream limit without allocating a full batch.
    const block = new Uint8Array(1_000_000);
    async function read(bytes: number, count?: number, status = 200) {
      let remaining = bytes;
      const fetcher = boundedImageFetch(invalid, async () => new Response(new ReadableStream<Uint8Array>({
        pull(controller) {
          const chunk = block.subarray(0, Math.min(remaining, block.length));
          controller.enqueue(chunk);
          remaining -= chunk.length;
          if (!remaining) controller.close();
        },
      }), { status }), count);
      const response = await fetcher('https://example.invalid');
      await response.body!.pipeTo(new WritableStream());
    }

    const oneImage = 4 * Math.ceil(20_000_000 / 3);
    const metadata = 64 * 1024;
    await read(65_000_000, 4);
    await read(10 * oneImage + metadata, 10);
    await assert.rejects(read(oneImage + metadata + 1, 1), /Invalid output/);
    await assert.rejects(read(10 * oneImage + metadata + 1, 10), /Invalid output/);
    await assert.rejects(read(64_000_001), /Invalid output/);
    await assert.rejects(read(64_000_001, 10, 400), /Invalid output/);
  });

  it('rejects invalid batch counts before dispatch', () => {
    for (const count of [0, 1.5, 11, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(() => boundedImageFetch(invalid, fetch, count), /Invalid output/);
    }
  });

  it('aborts a stalled body after response headers and releases its source', async () => {
    let cancelled = false;
    const control = new AbortController();
    const fetcher = boundedImageFetch(invalid, async () => new Response(new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array([1])); }, cancel() { cancelled = true; },
    })));
    const response = await fetcher('https://example.invalid', { signal: control.signal });
    const body = response.arrayBuffer();
    control.abort();
    await assert.rejects(body);
    assert(cancelled);
  });
});
