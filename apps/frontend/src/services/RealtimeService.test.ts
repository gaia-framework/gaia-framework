import { expect, it, vi } from 'vitest';
import type { GaiaFrameworkClient } from '@gaia-framework/browser-sdk';
import { RealtimeService } from './RealtimeService';

it('bounds uploaded previews, scopes them to their session and consumes them once', async () => {
  const uploadImage = vi.fn();
  const service = new RealtimeService({ voiceSessions: { uploadImage } } as unknown as GaiaFrameworkClient);

  for (let index = 0; index < 5; index++) {
    uploadImage.mockResolvedValue({ mediaId: String(index) });

    await service.uploadVoiceImage('call', 'data:image/png;base64,c3ludGhldGlj');
  }

  expect(service.takeVoiceImagePreview('call', '0')).toBeUndefined();
  expect(service.takeVoiceImagePreview('other-call', '4')).toBeUndefined();
  expect(service.takeVoiceImagePreview('call', '4')).toMatchObject({ mediaId: '4', type: 'image/png' });
  expect(service.takeVoiceImagePreview('call', '4')).toBeUndefined();

  const abort = new AbortController();
  abort.abort();
  uploadImage.mockResolvedValue({ mediaId: 'cancelled' });

  await service.uploadVoiceImage('call', 'data:image/png;base64,c3ludGhldGlj', abort.signal);

  expect(service.takeVoiceImagePreview('call', 'cancelled')).toBeUndefined();
});
