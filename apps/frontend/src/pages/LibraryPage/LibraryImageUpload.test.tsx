import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import LibraryImageUpload from './LibraryImageUpload';

const uploadImage = vi.hoisted(() => vi.fn());
vi.mock('../../hooks/useServices', () => ({ useServices: () => ({ mediaService: { uploadImage } }) }));
vi.mock('../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'dark' }) }));
afterEach(() => vi.unstubAllGlobals());

beforeEach(() => {
  uploadImage.mockReset();
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL() { return 'blob:preview'; }
    static revokeObjectURL() {}
  });
});

it('saves chosen names and retries only the images that failed', async () => {
  uploadImage.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('Storage unavailable')).mockResolvedValueOnce({});
  const user = userEvent.setup();
  const onSaved = vi.fn();
  render(<LibraryImageUpload onSaved={onSaved} />);
  const files = ['uuid.png', 'companion.png'].map(name => new File(['data'], name, { type: 'image/png' }));
  await user.upload(screen.getByLabelText('Choose images to upload'), files);
  const [name] = screen.getAllByRole('textbox', { name: 'File name' });
  await user.clear(name);
  await user.type(name, 'Character sheet');
  await user.click(screen.getByRole('button', { name: 'Save to library' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Storage unavailable');
  expect(uploadImage).toHaveBeenNthCalledWith(1, files[0], expect.any(AbortSignal), 'Character sheet.png');
  await user.click(screen.getByRole('button', { name: 'Save to library' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(uploadImage).toHaveBeenCalledTimes(3);
  expect(uploadImage).toHaveBeenLastCalledWith(files[1], expect.any(AbortSignal), 'companion.png');
  expect(onSaved).toHaveBeenCalledTimes(2);
});

it('reviews dropped and pasted files, removes one, and discards the queue on cancel', async () => {
  const user = userEvent.setup();
  render(<LibraryImageUpload onSaved={vi.fn()} />);

  const launch = screen.getByRole('button', { name: 'Upload images' });
  await user.click(launch);
  const save = screen.getByRole('button', { name: 'Save to library' });
  expect(save).toBeDisabled();

  const first = new File(['a'], 'first.png', { type: 'image/png' });
  const second = new File(['b'], 'second.jpg', { type: 'image/jpeg' });
  const zone = screen.getByRole('button', { name: /Choose images/ });
  fireEvent.drop(zone, { dataTransfer: { files: [first] } });
  fireEvent.paste(zone, { clipboardData: { files: [second] } });
  expect(screen.getByText('2 images selected')).toBeVisible();
  expect(save).toBeEnabled();

  await user.click(screen.getByRole('button', { name: 'Remove first.png' }));
  expect(screen.getByRole('textbox')).toHaveValue('second');
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await user.click(launch);
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(uploadImage).not.toHaveBeenCalled();
});

it('keeps valid images when a batch contains invalid, oversized and empty files', async () => {
  const user = userEvent.setup();
  render(<LibraryImageUpload onSaved={vi.fn()} />);
  await user.click(screen.getByRole('button', { name: 'Upload images' }));

  const large = new File(['image'], 'huge.png', { type: 'image/png' });
  Object.defineProperty(large, 'size', { value: 20 * 1024 * 1024 + 1 });
  const files = [
    large,
    new File(['ok'], 'photo.webp', { type: 'image/webp' }),
    new File([], 'empty.png', { type: 'image/png' }),
    new File(['no'], 'instructions.pdf', { type: 'application/pdf' }),
  ];
  fireEvent.drop(screen.getByRole('button', { name: /Choose images/ }), { dataTransfer: { files } });
  const warning = screen.getByRole('alert');
  expect(warning).toHaveTextContent('20 MB');
  expect(warning).toHaveTextContent('Empty images');
  expect(warning).toHaveTextContent('PNG, JPEG, or WebP');
  expect(screen.getByRole('textbox')).toHaveValue('photo');
  await user.click(screen.getByRole('button', { name: 'Save to library' }));
  expect(uploadImage).toHaveBeenCalledTimes(1);
  expect(uploadImage).toHaveBeenCalledWith(files[1], expect.any(AbortSignal), 'photo.webp');
});
