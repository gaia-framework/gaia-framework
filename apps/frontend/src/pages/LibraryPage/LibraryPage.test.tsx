import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import LibraryPage, { createMediaDownloadUrl } from './LibraryPage';

describe('Library media downloads', () => {
  it('requests attachment delivery without replacing existing signed query parameters', () => {
    const result = new URL(createMediaDownloadUrl('/api/v1/media/content/capability-token?signature=value'));

    expect(result.pathname).toBe('/api/v1/media/content/capability-token');
    expect(result.searchParams.get('signature')).toBe('value');
    expect(result.searchParams.get('download')).toBe('1');
  });
});

const notificationState = vi.hoisted(() => ({ notifications: [] as { type: string; id: string }[] }));
vi.mock('../../hooks/useNotifications', () => ({ useNotifications: () => notificationState }));

it('refreshes the library when a video finishes after the original page was closed', async () => {
  mediaService.listMedia.mockResolvedValue({ items: [], nextCursor: null });
  const page = <MemoryRouter><LibraryPage /></MemoryRouter>;
  const view = render(page);
  await waitFor(() => expect(mediaService.listMedia).toHaveBeenCalled());
  mediaService.listMedia.mockResolvedValue({ items: [{
    id: 'completed-clip', type: 'video', fileName: 'Recovered.mp4', mimeType: 'video/mp4',
    origin: 'generated', signedUrl: '/clip', signedUrlExpiresAt: '2099-01-01', createdAt: '2026-12-11T19:38:00Z',
  }], nextCursor: null });
  notificationState.notifications = [{ type: 'media.video_saved', id: 'completion' }];
  try {
    view.rerender(<MemoryRouter><LibraryPage /></MemoryRouter>);
    expect(await screen.findByRole('article', { name: 'Recovered.mp4' })).toBeVisible();
  } finally {
    notificationState.notifications = [];
  }
});

const { mediaService } = vi.hoisted(() => ({ mediaService: { listMedia: vi.fn(), generateImage: vi.fn(), getMedia: vi.fn(), listImageModels: vi.fn().mockResolvedValue({models:[]}), listVideoModels: vi.fn().mockResolvedValue({models:[]}) } }));
const videoRenderService = vi.hoisted(() => {
  const snapshot = { pending: [], revision: 0, notice: '' };
  return { subscribe: () => () => {}, getSnapshot: () => snapshot };
});
vi.mock('../../hooks/useServices', () => ({ useServices: () => ({ mediaService, videoRenderService }) }));
vi.mock('../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'dark' }) }));

it('keeps file actions keyboard accessible and identifies each download', async () => {
  mediaService.listMedia.mockResolvedValue({ items: [{
    id: 'file', type: 'file', fileName: 'Run notes.txt', mimeType: 'text/plain', origin: 'uploaded', fileSize: 120,
    signedUrl: '/media/file', signedUrlExpiresAt: '2099-01-01', createdAt: '2026-11-27T10:00:00Z',
  }], nextCursor: null });
  const user = userEvent.setup();
  render(<MemoryRouter><LibraryPage /></MemoryRouter>);
  const card = within(await screen.findByRole('article', { name: 'Run notes.txt' }));
  expect(card.getByRole('link', { name: 'Download Run notes.txt' })).toBeVisible();
  const trigger = card.getByRole('button', { name: 'More actions for Run notes.txt' });
  trigger.focus();
  await user.keyboard('{Enter}');
  const menu = within(await screen.findByRole('menu'));
  expect(menu.getByRole('menuitem', { name: /Remove from Library/ })).toHaveFocus();
  expect(menu.queryByRole('menuitem', { name: 'Use for edit' })).toBeNull();
  await user.keyboard('{ArrowDown}');
  expect(menu.getByRole('menuitem', { name: 'Delete permanently' })).toHaveFocus();
  await user.keyboard('{Escape}');
  expect(trigger).toHaveFocus();
});

it('advances the image with Enter and returns focus to the original thumbnail', async () => {
  mediaService.listMedia.mockResolvedValue({ items: ['First', 'Second'].map(name => ({
    id: name, type: 'image', fileName: name + '.png', mimeType: 'image/png', origin: 'uploaded',
    signedUrl: '/images/' + name, signedUrlExpiresAt: '2099-01-01', createdAt: '2026-11-27T10:00:00Z',
  })), nextCursor: null });
  const user = userEvent.setup();
  render(<MemoryRouter><LibraryPage /></MemoryRouter>);
  const opener = await screen.findByRole('button', { name: 'Open image viewer for First.png' });
  opener.focus();
  await user.keyboard('{Enter}');
  const viewer = within(screen.getByRole('dialog', { name: 'Image viewer' }));
  await user.tab();
  expect(viewer.getByRole('button', { name: 'Next' })).toHaveFocus();
  await user.keyboard('{Enter}');
  expect(viewer.getByRole('img', { name: 'Second.png' })).toBeVisible();
  await user.keyboard('{Escape}');
  expect(opener).toHaveFocus();
});

it('reopens a blank video player even when the refreshed delivery URL is identical', async () => {
  const clip = {
    id: 'clip', type: 'video', fileName: 'Lake.mp4', mimeType: 'video/mp4', origin: 'generated',
    fileSize: 500, signedUrl: '/media/lake.mp4', signedUrlExpiresAt: '2099-01-01', createdAt: '2026-12-07',
  };
  mediaService.listMedia.mockResolvedValue({ items: [clip], nextCursor: null });
  mediaService.getMedia.mockResolvedValue(clip);
  const user = userEvent.setup();
  render(<MemoryRouter><LibraryPage /></MemoryRouter>);
  const original = await screen.findByLabelText('Lake.mp4', { selector: 'video' });
  await user.click(screen.getByRole('button', { name: 'More actions for Lake.mp4' }));
  await user.click(screen.getByRole('menuitem', { name: 'Reload video' }));
  expect(mediaService.getMedia).toHaveBeenCalledWith('clip');
  expect(screen.getByLabelText('Lake.mp4', { selector: 'video' })).not.toBe(original);
  expect(screen.getByLabelText('Lake.mp4', { selector: 'video' })).toHaveAttribute('src', clip.signedUrl);
});

it('offers saved-image operations only for capable models and clears them when switching models', async () => {
  mediaService.listImageModels.mockResolvedValueOnce({ models: [
    { id: 'google/nano-banana-3', displayName: 'Nano Banana 3', provider: 'Google AI', capabilities: {
      sourceOperations: ['upscale', 'layers', 'cutout'], sizes: ['auto', '2048x2048'], backgrounds: ['opaque', 'transparent'],
      outputFormats: ['png', 'jpeg'], customSize: { multiple: 16 },
    } },
    { id: 'google/nano-banana-2', displayName: 'Nano Banana 2', provider: 'Google AI' },
    { id: 'bfl/flux-3.1-image', displayName: 'FLUX 3.1 Image (BFL)', provider: 'BFL' },
  ] });
  mediaService.listMedia.mockResolvedValue({ items: [], nextCursor: null });
  mediaService.generateImage.mockResolvedValue({ media: [{ id: 'generated' }] });
  const user = userEvent.setup();
  render(<MemoryRouter><LibraryPage /></MemoryRouter>);
  await user.click(await screen.findByRole('button', { name: 'Create image' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Create image' }));

  await user.selectOptions(dialog.getByLabelText('Operation'), 'upscale');
  expect(dialog.getByLabelText('Source image')).toBeVisible();
  expect(dialog.getByRole('button', { name: 'Upscale image' })).toBeDisabled();

  await user.selectOptions(dialog.getByLabelText('Operation'), 'cutout');
  expect(dialog.getByLabelText('Subject to keep (optional)')).toBeVisible();
  expect(dialog.getByRole('button', { name: 'Create cutout' })).toBeDisabled();

  await user.selectOptions(dialog.getByLabelText('Model'), 'google/nano-banana-2');
  expect(dialog.queryByLabelText('Operation')).toBeNull();
  await user.selectOptions(dialog.getByLabelText('Model'), 'bfl/flux-3.1-image');
  expect(dialog.getByRole('option', { selected: true })).toHaveTextContent(/^FLUX 3.1 Image \(BFL\)$/);
  expect(dialog.queryByLabelText('Operation')).toBeNull();
  expect(dialog.queryByLabelText('Source image')).toBeNull();
  await user.type(dialog.getByLabelText('Prompt'), 'A lighthouse');
  await user.click(dialog.getByRole('button', { name: 'Generate image' }));
  expect(mediaService.generateImage).toHaveBeenCalledWith(
    { model: 'bfl/flux-3.1-image', prompt: 'A lighthouse' }, expect.any(AbortSignal),
  );
});

it.each(['card', 'notification'])('opens video details from a %s and copies the full prompt', async (source) => {
  const prompt = 'The GAIA companion waves goodbye at the workbench.';
  const clip = { id: 'workbench', type: 'video', prompt, fileName: 'workbench.mp4', mimeType: 'video/mp4',
    origin: 'generated', generationModel: 'alibaba/happywan', resolution: { width: 1920, height: 1080 },
    duration: 15, fileSize: 25477557, signedUrl: '/video.mp4', createdAt: '2026-12-11T17:00:00Z' };
  mediaService.listMedia.mockResolvedValue({ items: [clip], nextCursor: null });
  mediaService.getMedia.mockResolvedValue(clip);
  const user = userEvent.setup();
  render(<MemoryRouter initialEntries={[source === 'card' ? '/library' : '/library?video=workbench']}><LibraryPage /></MemoryRouter>);
  if (source === 'card') await user.click(await screen.findByRole('button', { name: /^Details for/ }));
  const viewer = within(await screen.findByRole('dialog', { name: 'Video details' }));
  expect(await viewer.findByLabelText('Saved video playback')).toHaveAttribute('src', clip.signedUrl);
  expect(viewer.getByText('1920 × 1080')).toBeVisible();
  expect(viewer.getByText(clip.generationModel)).toBeVisible();
  await user.click(viewer.getByRole('button', { name: 'Copy prompt' }));
  expect(await navigator.clipboard.readText()).toBe(prompt);
  await user.click(viewer.getByRole('button', { name: 'Done' }));
  expect(screen.queryByRole('dialog', { name: 'Video details' })).toBeNull();
  if (source === 'card') expect(screen.getByRole('button', { name: /^Details for/ })).toHaveFocus();
});

it('shows the original filename in media details without exposing storage names as titles', async () => {
  const fileName = `1-${'a'.repeat(64)}.png`;
  const item = {
    id: 'file', type: 'image', fileName, mimeType: 'image/png', origin: 'uploaded', fileSize: 120,
    signedUrl: '/media/image', signedUrlExpiresAt: '2099-01-01', createdAt: '2026-11-27T10:00:00Z',
  };
  mediaService.listMedia.mockResolvedValue({ items: [item], nextCursor: null });
  const user = userEvent.setup();
  render(<MemoryRouter><LibraryPage /></MemoryRouter>);

  const details = await screen.findByRole('button', { name: 'Details for Saved image' });
  await user.click(details);
  const viewer = within(await screen.findByRole('dialog', { name: 'Media details' }));
  expect(viewer.getByRole('img')).toHaveAttribute('src', item.signedUrl);
  await user.click(viewer.getByRole('button', { name: 'Copy filename' }));
  expect(await navigator.clipboard.readText()).toBe(fileName);
  await user.keyboard('{Escape}');
  await waitFor(() => expect(details).toHaveFocus());
});

it('keeps both type pickers in sync and restores search focus after clearing filters', async () => {
  mediaService.listMedia.mockResolvedValue({ items: [], nextCursor: null });
  const user = userEvent.setup();
  render(<MemoryRouter><LibraryPage /></MemoryRouter>);

  await user.click(screen.getByRole('button', { name: 'Videos' }));
  expect(screen.getByLabelText('Type')).toHaveValue('video');
  await user.selectOptions(screen.getByLabelText('Type'), 'image');
  expect(screen.getByRole('button', { name: 'Images' })).toHaveAttribute('aria-pressed', 'true');
  await user.click(await screen.findByRole('button', { name: 'Clear filters' }));
  expect(screen.getByRole('searchbox')).toHaveFocus();
  expect(screen.getByLabelText('Type')).toHaveValue('all');
  expect(await screen.findByText('Your library is empty')).toBeVisible();
});

it('starts a video from a saved image using a model that accepts references', async () => {
  mediaService.listVideoModels.mockResolvedValueOnce({ models: [
    { id: 'text', provider: 'First', displayName: 'No references' },
    { id: 'ref', provider: 'Second', displayName: 'Reference model',
      capabilities: { referenceImages: true, maxReferences: 4, resolutions: [], aspectRatios: [] } },
  ] });
  mediaService.listMedia.mockResolvedValue({ items: [{
    id: 'mascot', type: 'image', fileName: 'GAIA.png', mimeType: 'image/png', origin: 'uploaded',
    fileSize: 120, signedUrl: '/media/image', createdAt: '2026-11-27T10:00:00Z',
  }], nextCursor: null });

  const user = userEvent.setup();
  render(<MemoryRouter><LibraryPage /></MemoryRouter>);
  await user.click(await screen.findByRole('button', { name: 'More actions for GAIA.png' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Use in video' }));
  const composer = within(await screen.findByRole('dialog', { name: 'Create video' }));
  expect(composer.getByLabelText('Video model')).toHaveValue('ref');
  expect(composer.getByRole('list', { name: 'Selected media' })).toHaveTextContent('GAIA.png');
  expect(composer.getByRole('button', { name: 'Generate video' })).toBeDisabled();
});
