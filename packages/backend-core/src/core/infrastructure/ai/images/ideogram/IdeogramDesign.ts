import sharp from 'sharp';
import { z } from 'zod';
import type { ImageEditBytes } from '../../../../domain/ports/ai/images/ImageEditingProvider.js';
import type { LayerizationOptions } from '../../../../domain/ports/ai/images/ImageLayerizationProvider.js';
import type { RemoteMediaFetcher } from '../../../../domain/ports/services/media/RemoteMediaFetcher.js';
import { addIdeogramFile, IdeogramError, type IdeogramApi } from '../../ideogram/IdeogramApi.js';
import { escapeXml } from './IdeogramLayers.js';

const maxBytes = 13 * 1024 ** 2;
const maxPixels = 32_000_000;
const maxElements = 6000;
const dimension = z.number().positive().max(16384);
const position = z.number().min(-32768).max(32768);
const box = z.object({ x: position, y: position, width: dimension, height: dimension });
const common = { box, rotation: z.number().min(-3600).max(3600).default(0) };
const opacity = z.number().min(0).max(1).default(1);
const color = z.string().regex(/^#[\da-f]{6}([\da-f]{2})?$/i);

const textLayer = z.object({
  ...common,
  type: z.literal('text'),
  text: z.string().max(4000),
  opacity,
  font: z.object({
    size_px: dimension,
    family: z.string().max(256),
    weight: z.number().min(1).max(1000).default(400),
    style: z.enum(['normal', 'italic']).default('normal'),
  }),
  layout: z.object({
    alignment: z.enum(['left', 'right', 'center', 'justify']).default('left'),
    line_height: z.number().positive().max(10).default(1.2),
    letter_spacing_em: z.number().min(-10).max(10).default(0),
    text_transform: z.enum(['none', 'uppercase', 'lowercase']).optional(),
  }),
  fill: z.discriminatedUnion('type', [
    z.object({ type: z.literal('solid'), color }),
    z.object({
      type: z.literal('gradient'),
      angle_deg: z.number(),
      stops: z.array(z.object({ color, position: z.number().min(0).max(1) })).min(1).max(64),
    }),
  ]),
});

const raster = z.object({
  ...common,
  type: z.literal('image'),
  image: z.object({ url: z.url({ protocol: /^https$/ }) }),
});

const container = z.object({
  ...common,
  type: z.literal('container'),
  style: z.object({ background_color: color.optional(), opacity, border_radius_px: z.number().nonnegative().default(0) }),
});

const response = z.object({
  data: z.array(z.object({
    is_image_safe: z.literal(true),
    document: z.object({
      schema_version: z.literal(1),
      canvas: z.object({ width: dimension.int(), height: dimension.int() }),
      layers: z.array(z.discriminatedUnion('type', [raster, textLayer, container])).min(2).max(256),
    }),
  })).length(1),
});

// Match the editor's element budget before downloading assets or expanding multi-line text.
function validateElementCount(layers: z.infer<typeof response>['data'][number]['document']['layers']) {
  let count = layers.length;
  for (const layer of layers) {
    if (layer.type !== 'text') continue;

    // Each extra line adds a text element. Gradients add defs, linearGradient and its stops.
    count += layer.text.split('\n').length - 1;
    if (layer.fill.type === 'gradient') count += 2 + layer.fill.stops.length;
    if (count > maxElements) throw tooLarge();
  }
}

function rotation({ box: b, rotation: angle }: z.infer<typeof raster | typeof textLayer | typeof container>) {
  return angle ? ` transform="rotate(${angle} ${b.x + b.width / 2} ${b.y + b.height / 2})"` : '';
}

function bounds(b: z.infer<typeof box>) {
  return `x="${b.x}" y="${b.y}" width="${b.width}" height="${b.height}"`;
}

function renderFill(fill: z.infer<typeof textLayer>['fill'], id: string) {
  if (fill.type === 'solid') return { defs: '', paint: fill.color };

  const stops = fill.stops.map(stop => `<stop offset="${stop.position}" stop-color="${stop.color}"/>`).join('');
  const defs = `<defs><linearGradient id="${id}" gradientTransform="rotate(${fill.angle_deg} .5 .5)">${stops}</linearGradient></defs>`;
  return { defs, paint: `url(#${id})` };
}

function renderText(layer: z.infer<typeof textLayer>, index: number) {
  const { box: b, font, layout } = layer;
  const family = /^[\w ,"'-]{1,100}$/.test(font.family) ? escapeXml(font.family) + ', sans-serif' : 'sans-serif';
  const { paint, defs } = renderFill(layer.fill, `gradient-${index}`);
  const anchor = ({ left: 'start', center: 'middle', right: 'end', justify: 'start' } as const)[layout.alignment];
  const x = b.x + b.width * { start: 0, middle: 0.5, end: 1 }[anchor];
  const lines = layer.text.split(/\r?\n/);
  const baseline = b.y + (b.height - (lines.length - 1) * layout.line_height * font.size_px) / 2 + font.size_px * 0.36;
  const width = lines.length === 1 ? ` textLength="${b.width}" lengthAdjust="spacingAndGlyphs"` : '';

  return defs + lines.map((line, lineIndex) => {
    const y = baseline + lineIndex * layout.line_height * font.size_px;
    let content = line;
    if (layout.text_transform === 'uppercase') content = line.toUpperCase();
    if (layout.text_transform === 'lowercase') content = line.toLowerCase();

    return `<text id="title-${index}-${lineIndex}" x="${x}" y="${y}" text-anchor="${anchor}"${width}${rotation(layer)}`
      + ` font-family="${family}" font-size="${font.size_px}" font-style="${font.style}" font-weight="${font.weight}"`
      + ` letter-spacing="${layout.letter_spacing_em * font.size_px}" fill="${paint}" opacity="${layer.opacity}">${escapeXml(content)}</text>`;
  }).join('');
}

function tooLarge() {
  return new IdeogramError(413, 'The Ideogram design exceeds the layer editor size limit.');
}

async function downloadRaster(media: RemoteMediaFetcher, url: string, signal: AbortSignal, budget: { bytes: number; pixels: number }) {
  if (budget.bytes <= 0 || budget.pixels <= 0) throw tooLarge();
  const { buffer } = await media.fetch(url, {
    maximumBytes: budget.bytes, timeoutMs: 60_000, defaultMimeType: 'image/png', abortSignal: signal,
  });
  signal.throwIfAborted();
  const decoder = sharp(buffer, { limitInputPixels: Math.min(maxPixels, budget.pixels) });
  const info = await decoder.metadata();
  if (!['png', 'jpeg', 'webp'].includes(info.format) || (info.pages ?? 1) !== 1) {
    throw new IdeogramError(502, 'Unsupported Ideogram layer image.');
  }

  const png = await decoder.rotate().png().toBuffer();
  budget.bytes -= png.length;
  budget.pixels -= info.width * info.height;
  if (budget.bytes < 0 || budget.pixels < 0) throw tooLarge();
  return png.toString('base64');
}

export async function prepareIdeogramDesign(
  api: IdeogramApi, media: RemoteMediaFetcher, image: ImageEditBytes, options: LayerizationOptions, signal: AbortSignal,
) {
  const form = new FormData();
  addIdeogramFile(form, 'image', image);
  form.set('editable_text', String(options.editableText ?? true));
  if (options.prompt?.trim()) form.set('prompt', options.prompt.trim());

  const result = response.safeParse(await api.request('/design/layerize/ideogram-4-6', signal, form));
  if (!result.success) throw new IdeogramError(502, 'Ideogram did not return a usable multi-layer design.');
  const { canvas, layers } = result.data.data[0].document;
  if (canvas.width * canvas.height > maxPixels) throw tooLarge();
  validateElementCount(layers);

  // Reconstruct passive markup in paint order. Never pass signed assets, provider markup or font URLs to clients.
  const parts: string[] = [];
  const budget = { bytes: maxBytes, pixels: maxPixels * 3 };
  for (const [index, layer] of layers.entries()) {
    signal.throwIfAborted();
    if (layer.type === 'image') {
      const data = await downloadRaster(media, layer.image.url, signal, budget);
      const name = index === 0 ? 'background' : `artwork-${index}`;
      parts.push(`<image id="${name}" ${bounds(layer.box)} preserveAspectRatio="none"${rotation(layer)} href="data:image/png;base64,${data}"/>`);
    } else if (layer.type === 'text') {
      parts.push(renderText(layer, index));
    } else {
      const { style } = layer;
      parts.push(`<rect id="shape-${index}" ${bounds(layer.box)} rx="${style.border_radius_px}"${rotation(layer)}`
        + ` fill="${style.background_color ?? 'none'}" opacity="${style.opacity}"/>`);
    }
  }

  signal.throwIfAborted();
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${canvas.width} ${canvas.height}">${parts.join('')}</svg>`;
  if (Buffer.byteLength(svg) > 18 * 1024 ** 2) throw tooLarge();
  const hasEditableText = layers.some(layer => layer.type === 'text' && layer.text.trim().length > 0);
  return { svg, hasEditableText };
}
