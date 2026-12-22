import sharp from 'sharp';
import { z } from 'zod';
import type { RemoteMediaFetcher } from '../../../../domain/ports/services/media/RemoteMediaFetcher.js';
import type { ImageEditBytes } from '../../../../domain/ports/ai/images/ImageEditingProvider.js';
import { addIdeogramFile, IdeogramError, type IdeogramApi } from '../../ideogram/IdeogramApi.js';

const block = z.object({
  x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive(),
  text: z.string().max(4000), alignment: z.enum(['left', 'right', 'center']),
  font_name: z.string().nullish(), font_size: z.number().positive().nullish(),
  line_height: z.number().positive().nullish(), angle: z.number().optional(),
  color: z.string().nullish(), formatting: z.array(z.string()).default([]),
});
const layerResult = z.object({ data: z.array(z.object({
  base_image_url: z.url({ protocol: /^https$/ }), is_image_safe: z.literal(true),
  text_blocks: z.array(block).max(500),
})).length(1) });

export function escapeXml(source: string) {
  const printable = Array.from(source).filter(character => {
    const code = character.codePointAt(0) ?? 0;
    return code === 9 || code === 10 || code === 13
      || (code >= 0x20 && code <= 0xd7ff)
      || (code >= 0xe000 && code <= 0xfffd)
      || code >= 0x10000;
  });
  return printable.join('').replace(/[&<>"']/g, character =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[character]!);
}

function renderBlock(item: z.infer<typeof block>, index: number) {
  const font = /^[\w ,"'-]{1,100}$/.test(item.font_name ?? '') ? item.font_name! : 'sans-serif';
  const lines = item.text.split(/\r?\n/);
  const fontSize = Math.min(item.height / lines.length, item.font_size ? item.font_size * 96 / 72 : item.height);
  const lineHeight = fontSize * (item.line_height ?? 1.1);
  const x = item.x + item.width * { left: 0, center: 0.5, right: 1 }[item.alignment];
  const anchor = { left: 'start', center: 'middle', right: 'end' }[item.alignment];
  const fill = /^#[\da-f]{6}$/i.test(item.color ?? '') ? item.color! : '#000000';
  const weight = item.formatting.includes('bold') ? 'bold' : 'normal';
  const style = item.formatting.includes('italic') ? 'italic' : 'normal';
  const angle = item.angle ?? 0;

  return '<g id="text-block-' + index + '" transform="rotate(' + angle + ' ' + item.x + ' ' + item.y + ')">'
    + lines.map((line, lineIndex) => '<text x="' + x + '" y="' + (item.y + fontSize + lineIndex * lineHeight)
      + '" font-family="' + escapeXml(font) + '" font-size="' + fontSize + '" font-weight="' + weight
      + '" font-style="' + style + '" text-anchor="' + anchor + '" fill="' + fill + '">' + escapeXml(line) + '</text>').join('')
    + '</g>';
}

export async function prepareIdeogramLayers(api: IdeogramApi, media: RemoteMediaFetcher, image: ImageEditBytes, signal: AbortSignal) {
  const form = new FormData();
  addIdeogramFile(form, 'image', image);
  const result = layerResult.safeParse(await api.request('/design/layerize/ideogram-3', signal, form));
  if (!result.success) throw new IdeogramError(502, 'Ideogram did not return a usable layer document.');
  const design = result.data.data[0];
  if (!design.text_blocks.some(item => item.text.trim())) {
    throw new IdeogramError(422, 'Ideogram did not detect editable text in this image.');
  }
  const { buffer } = await media.fetch(design.base_image_url, {
    defaultMimeType: 'image/png', maximumBytes: 13 * 1024 ** 2, timeoutMs: 60_000, abortSignal: signal,
  });
  const base = await sharp(buffer, { limitInputPixels: 32e6 }).rotate().png().toBuffer({ resolveWithObject: true });
  const { width, height } = base.info;
  if (base.data.byteLength > 13 * 1024 ** 2 || width * height > 32e6) {
    throw new IdeogramError(413, 'The editable Ideogram document exceeds the layer editor size limit.');
  }
  signal.throwIfAborted();
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + width + ' ' + height + '">'
    + '<image id="background" width="' + width + '" height="' + height + '" href="data:image/png;base64,'
    + base.data.toString('base64') + '"/>'
    + design.text_blocks.map(renderBlock).join('') + '</svg>';
}
