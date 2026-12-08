import { deepStrictEqual, rejects } from 'node:assert/strict';
import sharp from 'sharp';
import sinon from 'sinon';
import { NanoBanana3Editor } from './NanoBanana3Editor.js';

const width = 512;
const height = 512;

async function solidImage(background: string, side = width) {
  return sharp({ create: { width: side, height: side, channels: 4, background } }).png().toBuffer();
}

async function buildEdit(mask: Buffer, result: Buffer) {
  const editor = new NanoBanana3Editor({ getString: () => 'test' } as never, 'google');
  const create = sinon.stub().resolves({
    status: 'completed',
    output_image: { mime_type: 'image/png', data: result.toString('base64') },
  });
  Object.assign(editor, { client: { interactions: { create } } });
  const source = await solidImage('#ff000080');
  const request = {
    images: [{ data: source, mimeType: 'image/png' }],
    mask: { data: mask, mimeType: 'image/png' },
    model: 'google/nano-banana-3',
    prompt: 'Turn the selected area blue',
    size: 'auto' as const,
    numberOfImages: 1,
    abortSignal: new AbortController().signal,
  };
  return { edit: () => editor.editImages(request), create };
}

describe('Nano Banana 3 painted selections', () => {
  it('preserves unselected RGBA pixels even if the provider repaints the whole canvas', async () => {
    const selection = Buffer.alloc(width * height);
    selection[1] = 255;
    const mask = await sharp(selection, { raw: { width, height, channels: 1 } }).png().toBuffer();
    const { edit, create } = await buildEdit(mask, await solidImage('blue'));
    const [result] = await edit();
    const pixels = await sharp(result.data).ensureAlpha().raw().toBuffer();

    deepStrictEqual([...pixels.subarray(0, 12)], [255, 0, 0, 128, 0, 0, 255, 255, 255, 0, 0, 128]);
    deepStrictEqual(create.firstCall.args[0].input.slice(0, 2).map(
      (part: { annotations: { reference_type: string }[] }) => part.annotations[0].reference_type,
    ), ['base_image', 'mask']);
  });

  it('rejects an empty selection before sending the provider a request', async () => {
    const { edit, create } = await buildEdit(await solidImage('black'), await solidImage('blue'));
    await rejects(edit(), /Paint a solid area/);
    sinon.assert.notCalled(create);
  });

  it('rejects a mask or provider output with different dimensions', async () => {
    const wrongMask = await buildEdit(await solidImage('white', 256), await solidImage('blue'));
    await rejects(wrongMask.edit(), /selection dimensions/);
    sinon.assert.notCalled(wrongMask.create);

    const wrongOutput = await buildEdit(await solidImage('white'), await solidImage('blue', 256));
    await rejects(wrongOutput.edit(), /source dimensions/);
  });
});
