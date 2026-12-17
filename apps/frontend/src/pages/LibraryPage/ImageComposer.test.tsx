import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import type { ImageGenerationModelInfo } from '@gaia-framework/browser-sdk';
import type { ComponentProps } from 'react';
import ImageComposerDialog from './ImageComposer';
import { useImageEditors } from './ImageReferences';

function ImageComposer(props: Omit<ComponentProps<typeof ImageComposerDialog>, 'editors'>) {
  const editors = useImageEditors(props.models);
  return <ImageComposerDialog {...props} editors={editors} />;
}

const mediaService = vi.hoisted(() => ({
  listMedia: vi.fn(), generateImage: vi.fn(), uploadImage: vi.fn(),
}));
const imageService = vi.hoisted(() => ({
  getEditingCapabilities: vi.fn(), editImage: vi.fn(),
}));
vi.mock('../../hooks/useServices', () => ({ useServices: () => ({ mediaService, imageService }) }));
vi.mock('../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'light' }) }));

const model: ImageGenerationModelInfo = {
  id: 'meta/muse-image-2.0', type: 'image', provider: 'Meta', providerModel: 'muse-image-2.0', displayName: 'Muse Image 2',
  capabilities: {
    referenceTagPrefix: '@Image', maxOutputImages: 10,
    sizes: ['auto', '1280x720'], outputFormats: ['png', 'jpeg', 'webp'],
    customSize: { multiple: 1, pixelRounding: 16, minPixels: 262144, maxPixels: 4608000, maxEdge: 4288, maxAspectRatio: 4 },
  },
};

const original = {
  id: 'sail', type: 'image', mimeType: 'image/png', fileName: 'sail.png', signedUrl: '/sail.png', fileSize: 1024,
};

beforeEach(() => {
  vi.clearAllMocks();
  mediaService.listMedia.mockResolvedValue({ items: [original] });
  imageService.getEditingCapabilities.mockResolvedValue({
    enabled: true,
    limits: { maxInputImages: 2, maxOutputImages: 3, maxInputBytes: 5000, maxTotalInputBytes: 10000, maxInputPixels: 1_000_000 },
    models: [{ id: model.id, maxInputImages: 10, maxOutputImages: 10, inputFormats: ['image/png'], capabilities: model.capabilities }],
  });
});

it('checks rounded pixel bounds while preserving exact submitted dimensions, format and count', async () => {
  const user = userEvent.setup();
  mediaService.generateImage.mockResolvedValue({ media: [{ id: 'generated' }] });
  render(<ImageComposer models={[model]} onClose={vi.fn()} onGenerated={vi.fn()} />);

  await user.type(screen.getByLabelText('Prompt'), 'Harbor');
  const size = screen.getByLabelText('Size');
  const button = screen.getByRole('button', { name: 'Generate image' });
  await user.type(size, '2145x2145');
  expect(button).toBeDisabled();
  expect(screen.getByText(/rounds up/)).toBeVisible();
  await user.clear(size);
  await user.type(size, '3000x512');
  expect(button).toBeDisabled();
  expect(screen.getByText(/aspect ratio/)).toBeVisible();
  await user.clear(size);
  await user.type(size, '1279x719');
  await user.selectOptions(screen.getByLabelText('File format'), 'webp');
  await user.selectOptions(screen.getByLabelText('Images'), '10');
  await user.click(button);
  expect(mediaService.generateImage).toHaveBeenCalledWith({
    model: model.id, prompt: 'Harbor', outputFormat: 'webp', numberOfImages: 10, size: '1279x719',
  }, expect.any(AbortSignal));
  expect(imageService.editImage).not.toHaveBeenCalled();
});

it('combines saved and uploaded images in order, respects server limits and retries an edit idempotently', async () => {
  const user = userEvent.setup();
  const saved = vi.fn();
  const uploaded = vi.fn();
  mediaService.uploadImage.mockResolvedValue({ ...original, id: 'lake', fileName: 'lake.png' });
  imageService.editImage.mockRejectedValueOnce(new Error('Connection lost')).mockResolvedValue({ images: [{ mediaId: 'edit' }] });
  render(<ImageComposer models={[model]} onClose={vi.fn()} onGenerated={saved} onUploaded={uploaded} />);
  await user.click(await screen.findByLabelText('Reference images (optional)'));
  await user.click(await screen.findByRole('option', { name: /sail.png/ }));
  await user.upload(screen.getByLabelText('Upload reference images'), new File(['a'], 'lake.png', { type: 'image/png' }));
  expect(await screen.findByText('lake.png')).toBeVisible();
  expect(uploaded).toHaveBeenCalledOnce();
  expect(screen.getByLabelText('Reference images (optional)')).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Upload images' })).toBeDisabled();
  const count = screen.getByLabelText('Images');
  expect(within(count).getAllByRole('option')).toHaveLength(3);
  await user.selectOptions(count, '3');
  await user.type(screen.getByLabelText('Prompt'), 'Place @Image1 in ');
  await user.click(screen.getByRole('button', { name: 'Insert @Image2 in prompt' }));
  await user.selectOptions(screen.getByLabelText('File format'), 'jpeg');
  const submit = screen.getByRole('button', { name: 'Save as 3 new images' });
  await user.click(submit);
  expect(await screen.findByText('Connection lost')).toBeVisible();
  await user.click(submit);
  expect(saved).toHaveBeenCalledOnce();
  expect(imageService.editImage).toHaveBeenCalledWith({
    model: model.id, prompt: 'Place @Image1 in @Image2', inputMediaIds: ['sail', 'lake'],
    numberOfImages: 3, outputFormat: 'jpeg',
  }, expect.any(String), expect.any(AbortSignal));
  expect(imageService.editImage.mock.calls[1][1]).toBe(imageService.editImage.mock.calls[0][1]);
  expect(mediaService.generateImage).not.toHaveBeenCalled();
});

it('renumbers kept images without silently redirecting removed tags to another image', async () => {
  const user = userEvent.setup();
  mediaService.listMedia.mockResolvedValue({ items: [original, { ...original, id: 'lake', fileName: 'lake.png' }] });
  render(<ImageComposer models={[model]} onClose={vi.fn()} onGenerated={vi.fn()} />);
  for (const name of [/sail.png/, /lake.png/]) {
    await user.click(await screen.findByLabelText('Reference images (optional)'));
    await user.click(await screen.findByRole('option', { name }));
  }

  const prompt = screen.getByLabelText('Prompt');
  await user.type(prompt, 'Repaint @Image1 like @Image2');
  await user.click(screen.getByRole('button', { name: 'Remove sail.png' }));
  expect(prompt).toHaveValue('Repaint [removed image] like @Image1');
  const submit = screen.getByRole('button', { name: 'Save as new image' });
  expect(submit).toBeDisabled();
  await user.click(screen.getByRole('button', { name: 'Insert @Image1 in prompt' }));
  expect(prompt).toHaveValue('Repaint @Image1 like @Image1');
  expect(submit).toBeEnabled();
});

it('checks edit prompt length and treats unrelated tags as ordinary text', async () => {
  const user = userEvent.setup();
  render(<ImageComposer models={[model]} onClose={vi.fn()} onGenerated={vi.fn()} />);
  await user.click(await screen.findByLabelText('Reference images (optional)'));
  await user.click(await screen.findByRole('option', { name: /sail.png/ }));
  const prompt = screen.getByLabelText('Prompt');
  const submit = screen.getByRole('button', { name: 'Save as new image' });
  fireEvent.change(prompt, { target: { value: 'a'.repeat(16_001) } });
  expect(submit).toBeDisabled();
  fireEvent.change(prompt, { target: { value: 'Print @Audio1, @Video1 and @Image2letters on @Image1' } });
  expect(submit).toBeEnabled();
});

it('prevents stale references from being sent to a model without editing support', async () => {
  const user = userEvent.setup();
  const other = { ...model, displayName: 'Other model', id: 'example/image', capabilities: {} };
  render(<ImageComposer models={[model, other]} onClose={vi.fn()} onGenerated={vi.fn()} />);
  await user.click(await screen.findByLabelText('Reference images (optional)'));
  await user.click(await screen.findByRole('option', { name: /sail.png/ }));
  await user.type(screen.getByLabelText('Prompt'), 'Recolor');
  await user.selectOptions(screen.getByLabelText('Model'), other.id);
  expect(screen.queryByLabelText('Upload reference images')).toBeNull();
  expect(screen.getByRole('button', { name: /Save as new/ })).toBeDisabled();
  await user.click(screen.getByRole('button', { name: 'Remove sail.png' }));
  expect(screen.getByRole('button', { name: 'Generate image' })).toBeEnabled();
});

it('allows prompt-only generation when image editing is disabled', async () => {
  const user = userEvent.setup();
  imageService.getEditingCapabilities.mockResolvedValueOnce({ enabled: false });
  render(<ImageComposer models={[model]} onClose={vi.fn()} onGenerated={vi.fn()} />);
  await user.type(screen.getByLabelText('Prompt'), 'Make a paper boat');
  expect(screen.queryByLabelText('Upload reference images')).toBeNull();
  expect(screen.getByRole('button', { name: 'Generate image' })).toBeEnabled();
});

it('keeps the lower count after removing a reference that applied the editing limit', async () => {
  const user = userEvent.setup();
  render(<ImageComposer models={[model]} onClose={vi.fn()} onGenerated={vi.fn()} />);
  await user.selectOptions(screen.getByLabelText('Images'), '10');
  await user.click(await screen.findByLabelText('Reference images (optional)'));
  await user.click(await screen.findByRole('option', { name: /sail.png/ }));
  expect(screen.getByLabelText('Images')).toHaveValue('3');
  await user.click(screen.getByRole('button', { name: 'Remove sail.png' }));
  expect(screen.getByLabelText('Images')).toHaveValue('3');
  expect(screen.getByRole('button', { name: 'Generate 3 images' })).toBeVisible();
});
