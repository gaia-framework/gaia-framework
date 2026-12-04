import type { GaiaFrameworkClient } from '@gaia-framework/browser-sdk';
import { describe, expect, it, vi } from 'vitest';
import { ImageService } from './ImageService';

const png = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });
const signal = new AbortController().signal;

function fixture(supportsMask = true, maxInputImages = 4) {
  const images = {
    getEditingCapabilities: vi.fn().mockResolvedValue({ enabled: true, limits: { maxInputImages }, models: [
      { id: 'paint', supportsMask, maxInputImages: 1 },
    ] }),
    uploadEditMask: vi.fn().mockResolvedValue({ mediaId: 'stored-mask' }),
  };
  return { images, service: new ImageService({ images } as unknown as GaiaFrameworkClient) };
}

describe('painted edit uploads', () => {
  it('uploads the exact painted bytes against the selected source and editor', async () => {
    const { service, images } = fixture();
    await expect(service.preparePaintedSelection('original', png, 'paint', 1, signal)).resolves.toEqual({
      selection: { maskSourceMediaId: 'original', maskMediaId: 'stored-mask', model: 'paint' },
      preview: { maskMediaId: 'stored-mask', maskUrl: 'data:image/png;base64,iVBORw==' },
    });
    expect(images.uploadEditMask).toHaveBeenCalledWith('original', 'data:image/png;base64,iVBORw==', { signal });
  });

  it.each([[false, 1], [true, 2]] as const)('rejects unsupported selections before upload (%s, %s)', async (supportsMask, inputs) => {
    const { service, images } = fixture(supportsMask);
    await expect(service.preparePaintedSelection('original', png, 'paint', inputs, signal)).rejects.toThrow();
    expect(images.uploadEditMask).not.toHaveBeenCalled();
  });

  it('honors the instance input limit even when the selected editor accepts more images', async () => {
    const { service, images } = fixture();
    images.getEditingCapabilities.mockResolvedValue({ enabled: true, limits: { maxInputImages: 1 },
      models: [{ id: 'paint', supportsMask: true, maxInputImages: 4 }] });
    await expect(service.preparePaintedSelection('source', png, 'paint', 2, signal)).rejects.toThrow();
    expect(images.uploadEditMask).not.toHaveBeenCalled();
  });
});
