import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import type { RetentionProvider } from '../ContextRetentionProviders.ts';
import { PdfMediaPageService } from '../../../../build/src/core/infrastructure/services/media/PdfMediaPageService.js';

export function nativeText(provider: RetentionProvider, role: string, content: string) {
  if (provider === 'google') return { role: role === 'assistant' ? 'model' : role, parts: [{ text: content }] };

  return { role, content };
}

function nativeMediaBlock(provider: RetentionProvider, type: 'image' | 'document', mime: string, data: string) {
  if (provider === 'google') return { inlineData: { mimeType: mime, data } };

  if (provider === 'anthropic') return { type, source: { type: 'base64', media_type: mime, data } };

  if (type === 'image') return { type: 'input_image', image_url: `data:${mime};base64,${data}`, detail: 'low' };

  return { type: 'input_file', filename: 'synthetic.pdf', file_data: `data:${mime};base64,${data}` };
}

export async function createNativeMediaFixture(provider: RetentionProvider) {
  const bytes = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="480" height="160"><rect width="480" height="160" fill="white"/><text x="20" y="90" font-size="44">IRIS-4827</text></svg>')).png().toBuffer();
  const data = bytes.toString('base64');
  const media = nativeMediaBlock(provider, 'image', 'image/png', data);
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);

  pdf.addPage([400, 200]).drawText('Unselected first page', { font, size: 20 });
  pdf.addPage([400, 200]).drawText('Document code: CEDAR-6842', { font, size: 20 });

  const excerpt = await new PdfMediaPageService().selectPdfPages(`data:application/pdf;base64,${Buffer.from(await pdf.save()).toString('base64')}`,
    [2], new AbortController().signal);
  const pdfData = excerpt.split(',')[1];
  const document = nativeMediaBlock(provider, 'document', 'application/pdf', pdfData);
  const parts: unknown[] = [media, document];
  const videoPath = provider === 'google' ? process.env.GAIA_NATIVE_MEDIA_VIDEO_PATH : undefined;

  if (provider === 'google') {
    assert(process.env.GAIA_NATIVE_MEDIA_AUDIO_PATH, 'Explicit synthetic spoken-code WAV required');

    const audio = await readFile(process.env.GAIA_NATIVE_MEDIA_AUDIO_PATH);

    assert(audio.length < 140000, 'Bounded synthetic audio');
    parts.push({ inlineData: { mimeType: 'audio/wav', data: audio.toString('base64') } });

    if (videoPath) {
      const video = await readFile(videoPath);

      assert(video.length < 50000, 'Bounded synthetic video');
      parts.push({ inlineData: { mimeType: 'video/mp4', data: video.toString('base64') } });
    }
  }

  const mediaMessage = provider === 'google' ? { role: 'user', parts } : { role: 'user', content: parts };

  return { mediaMessage, videoPath };
}
