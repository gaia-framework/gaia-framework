import type { ImageGenerationModelInfo } from '@gaia-framework/browser-sdk';

type Source = { mimeType?: string; generationModel?: string | null };

export function layerChoices(source: Source, models: ImageGenerationModelInfo[]) {
  const original = models.find(m => m.id === source.generationModel && m.capabilities?.supportsLayerEditor);
  const extractors = models.filter(m => m.capabilities?.layerization);
  const compatible = ['image/png', 'image/jpeg', 'image/webp'].includes(source.mimeType ?? '');
  const choices = compatible ? extractors : [];
  const native = original && !extractors.some(m => m.provider === original.provider);

  return native ? [original, ...choices] : choices;
}
