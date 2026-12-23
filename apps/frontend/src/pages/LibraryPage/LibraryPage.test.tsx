import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import LibraryPage from './LibraryPage';
import { createMediaDownloadUrl } from '../../utils/mediaDownload';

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

const { mediaService, imageService } = vi.hoisted(() => ({
  imageService: { getEditingCapabilities: vi.fn() },
  mediaService: {
    listMedia: vi.fn(),
    uploadRecording: vi.fn(),
    generateImage: vi.fn(),
    getMedia: vi.fn(),
    listImageModels: vi.fn().mockResolvedValue({ models: [] }),
    listMusicModels: vi.fn().mockResolvedValue({ models: [] }),
    listVideoModels: vi.fn().mockResolvedValue({ models: [] }),
  },
}));
const libraryRenderService = vi.hoisted(() => {
  const snapshot = { pending: [], revision: 0, notice: '' };
  return { subscribe: () => () => {}, getSnapshot: () => snapshot, generateMusic: vi.fn() };
});
vi.mock('../../hooks/useServices', () => ({ useServices: () => ({ mediaService, imageService, libraryRenderService }) }));
vi.mock('../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'dark' }) }));

const musicModel = {
  id: 'example/song', provider: 'example', displayName: 'Song',
  capabilities: {
    formats: ['mp3', 'wav'], editing: true, audioReference: true, minReferenceSeconds: 3,
    maxReferenceSeconds: 307, maxReferenceBytes: 64000000, uploadPartBytes: 8388608,
  },
};
const song = {
  id: 'track', type: 'audio', status: 'ready', origin: 'generated', generationModel: musicModel.id,
  mimeType: 'audio/mpeg', signedUrl: '/audio', createdAt: '2026-12-15T12:00:00Z', duration: 47,
  fileName: 'song.mp3', fileSize: 12000, metadata: { music: true, editable: true, songText: 'Morning light' },
};

it('keeps the same audio player and playback position when a new song arrives', async () => {
  mediaService.listMedia.mockResolvedValue({ items: [song], nextCursor: null });
  const view = render(<MemoryRouter><LibraryPage /></MemoryRouter>);
  const player = await screen.findByLabelText<HTMLAudioElement>('Play song.mp3');
  player.currentTime = 12;

  mediaService.listMedia.mockResolvedValue({
    items: [
      { ...song, id: 'second', fileName: 'second.mp3', signedUrl: '/second' },
      { ...song, signedUrl: '/rotated' },
    ],
    nextCursor: null,
  });
  notificationState.notifications = [{ type: 'media.music_saved', id: 'saved' }];
  try {
    view.rerender(<MemoryRouter><LibraryPage /></MemoryRouter>);
    expect(await screen.findByLabelText('Play second.mp3')).toBeVisible();
    expect(screen.getByLabelText('Play song.mp3')).toBe(player);
    expect(player).toHaveAttribute('src', '/audio');
    expect(player.currentTime).toBe(12);
  } finally {
    notificationState.notifications = [];
  }
});

it('opens a team media reference using current library access', async () => {
  mediaService.listMedia.mockResolvedValue({ items: [], nextCursor: null });
  mediaService.getMedia.mockResolvedValueOnce(song);
  render(<MemoryRouter initialEntries={['/library?media=track']}><LibraryPage /></MemoryRouter>);
  expect(await screen.findByLabelText('Saved audio playback')).toHaveAttribute('src', '/audio');
  expect(mediaService.getMedia).toHaveBeenCalledWith('track', expect.any(AbortSignal));
});

it('opens music notification details and keeps the selected song for a non-destructive edit', async () => {
  mediaService.listMedia.mockResolvedValue({ items: [song], nextCursor: null });
  mediaService.listMusicModels.mockResolvedValueOnce({ models: [musicModel] });
  mediaService.getMedia.mockResolvedValueOnce({ ...song, metadata: { ...song.metadata, songTitle: 'Dawn' } });
  const user = userEvent.setup();
  render(<MemoryRouter initialEntries={['/library?music=track']}><LibraryPage /></MemoryRouter>);
  expect(await screen.findByText('Morning light')).toBeVisible();
  expect(screen.getByRole('heading', { name: 'Dawn' })).toBeVisible();
  expect(screen.getByLabelText('Saved audio playback')).toHaveAttribute('src', '/audio');
  await user.click(await screen.findByRole('button', { name: 'Edit music' }));
  expect(await screen.findByLabelText('Song to edit')).toHaveValue('Dawn');
  expect(screen.getByRole('radio', { name: 'Edit song' })).toBeChecked();
  expect(screen.getByRole('button', { name: 'Generate edit' })).toBeDisabled();
  await user.type(screen.getByLabelText('What should change?'), 'Add horns');
  expect(screen.getByRole('button', { name: 'Generate edit' })).toBeEnabled();
});

it('lets the user retry playback in place after one automatic delivery refresh', async () => {
  const user = userEvent.setup();
  mediaService.listMedia.mockResolvedValue({ items: [song], nextCursor: null });
  mediaService.listMusicModels.mockResolvedValueOnce({ models: [musicModel] });
  mediaService.getMedia.mockResolvedValueOnce(song).mockResolvedValueOnce({ ...song, signedUrl: '/renewed' });
  render(<MemoryRouter initialEntries={['/library?music=track']}><LibraryPage /></MemoryRouter>);
  const player = await screen.findByLabelText('Saved audio playback');
  fireEvent.error(player);
  await waitFor(() => expect(player).toHaveAttribute('src', '/renewed'));
  fireEvent.error(player);
  await user.click(await screen.findByRole('button', { name: 'Retry playback' }));
  const retry = screen.getByLabelText('Saved audio playback');
  expect(retry).not.toBe(player);
  expect(retry).toHaveAttribute('src', '/renewed');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('recovers the track list and keeps the prompt and selection if a replacement upload fails', async () => {
  mediaService.listMedia.mockResolvedValue({ items: [song], nextCursor: null });
  mediaService.listMusicModels.mockResolvedValueOnce({ models: [musicModel] });
  const user = userEvent.setup();
  render(<MemoryRouter><LibraryPage /></MemoryRouter>);
  await user.click(await screen.findByRole('button', { name: 'Create music' }));
  await user.type(screen.getByLabelText('Prompt'), 'Keep the beat');
  mediaService.listMedia.mockRejectedValueOnce(new Error('offline'));
  await user.click(screen.getByRole('radio', { name: 'Reference' }));
  await user.click(await screen.findByRole('button', { name: 'Try again' }));
  await user.click(screen.getByLabelText('Instrumental reference'));
  await user.click(await screen.findByRole('option', { name: /song.mp3/ }));
  mediaService.uploadRecording.mockRejectedValueOnce(new Error('bad recording'));
  await user.upload(document.querySelector<HTMLInputElement>('#music-upload')!, new File(['song'], 'test.wav'));
  expect(await screen.findByRole('alert')).toHaveTextContent('Upload failed');
  expect(screen.getByLabelText('Instrumental reference')).toHaveValue('song.mp3');
  expect(screen.getByLabelText('Prompt')).toHaveValue('Keep the beat');
  expect(screen.getByLabelText('Selected audio')).toHaveAttribute('src', '/audio');
  await user.click(screen.getByRole('radio', { name: 'New song' }));
  expect(screen.queryByLabelText('Selected audio')).not.toBeInTheDocument();
  libraryRenderService.generateMusic.mockResolvedValueOnce({ media: [song] });
  await user.click(screen.getByRole('button', { name: 'Generate music' }));
  expect(libraryRenderService.generateMusic.mock.calls.at(-1)?.[0]).toEqual({
    prompt: 'Keep the beat', model: musicModel.id, format: 'mp3',
  });
  expect(await screen.findByLabelText('Generated music')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Edit music' }));
  expect(screen.getByLabelText('Song to edit')).toHaveValue('song.mp3');
  expect(screen.getByLabelText('What should change?')).toHaveValue('');
});

it('explains missing editable songs and preserves a long draft on generation failure', async () => {
  mediaService.listMedia.mockResolvedValue({ items: [], nextCursor: null });
  mediaService.listMusicModels.mockResolvedValueOnce({ models: [musicModel] });
  const user = userEvent.setup();
  render(<MemoryRouter><LibraryPage /></MemoryRouter>);
  await user.click(await screen.findByRole('button', { name: 'Create music' }));
  await user.click(screen.getByRole('radio', { name: 'Edit song' }));
  expect(await screen.findByText(/No editable songs yet/)).toBeVisible();
  await user.click(screen.getByRole('radio', { name: 'New song' }));
  const draft = 'music '.repeat(1300);
  fireEvent.change(screen.getByLabelText('Prompt'), { target: { value: draft } });
  expect(screen.getByText('200 characters remaining')).toBeVisible();
  libraryRenderService.generateMusic.mockRejectedValueOnce(new Error('Check your connection.'));
  await user.click(screen.getByRole('button', { name: 'Generate music' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Check your connection.');
  expect(screen.getByLabelText('Prompt')).toHaveValue(draft);
});

it('keeps source choices separate when switching music modes with the keyboard', async () => {
  const reference = { ...song, id: 'recording', fileName: 'Beat.wav', mimeType: 'audio/wav', origin: 'uploaded', metadata: {} };
  mediaService.listMedia.mockResolvedValue({ items: [song, reference], nextCursor: null });
  mediaService.listMusicModels.mockResolvedValueOnce({ models: [musicModel] });
  const user = userEvent.setup();
  render(<MemoryRouter><LibraryPage /></MemoryRouter>);
  await user.click(await screen.findByRole('button', { name: 'Create music' }));
  await user.type(screen.getByLabelText('Prompt'), 'Keep the beat');
  const modes = within(screen.getByRole('group', { name: 'Start from' }));
  modes.getByRole('radio', { name: 'New song' }).focus();
  await user.keyboard('{ArrowRight}');
  const picker = screen.getByRole('combobox', { name: 'Instrumental reference' });
  expect(picker).toHaveAccessibleDescription(/MP3 or WAV/);
  await user.click(picker);
  await user.click(await screen.findByRole('option', { name: /Beat.wav/ }));
  await user.click(modes.getByRole('radio', { name: 'Edit song' }));
  expect(screen.getByLabelText('Song to edit')).toHaveValue('');
  expect(screen.getByRole('button', { name: 'Generate edit' })).toBeDisabled();
  await user.click(screen.getByLabelText('Song to edit'));
  await user.click(await screen.findByRole('option', { name: /song.mp3/ }));
  await user.click(modes.getByRole('radio', { name: 'Reference' }));
  expect(screen.getByLabelText('Instrumental reference')).toHaveValue('Beat.wav');
  await user.keyboard('{ArrowRight}');
  expect(screen.getByLabelText('Song to edit')).toHaveValue('song.mp3');
  libraryRenderService.generateMusic.mockResolvedValueOnce({ media: [song] });
  await user.click(screen.getByRole('button', { name: 'Generate edit' }));
  expect(libraryRenderService.generateMusic.mock.calls.at(-1)?.[0]).toEqual({
    prompt: 'Keep the beat', model: musicModel.id, format: 'mp3', editMediaId: song.id,
  });
});

it('hides music creation on legacy servers and omits unsupported input modes', async () => {
  mediaService.listMedia.mockResolvedValue({ items: [song], nextCursor: null });
  mediaService.listMusicModels.mockRejectedValueOnce(new Error('unsupported'));
  const first = render(<MemoryRouter><LibraryPage /></MemoryRouter>);
  await screen.findByRole('article');
  expect(screen.queryByRole('button', { name: 'Create music' })).not.toBeInTheDocument();
  first.unmount();
  mediaService.listMusicModels.mockResolvedValueOnce({
    models: [{ ...musicModel, capabilities: { formats: ['mp3'], editing: false, audioReference: false } }],
  });
  const user = userEvent.setup();
  render(<MemoryRouter><LibraryPage /></MemoryRouter>);
  await user.click(await screen.findByRole('button', { name: 'Create music' }));
  expect(await screen.findByLabelText('Prompt')).toBeVisible();
  expect(screen.queryByRole('group', { name: 'Start from' })).not.toBeInTheDocument();
});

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

const indexedVideo = {
  id: 'meta/muse-video-2.0', provider: 'Meta', displayName: 'Muse Video 2',
  capabilities: {
    videoEditing: true, videoExtension: true, extensionUsesFirstVideo: true, referenceTagStyle: 'indexed',
    referenceImages: true, maxReferences: 31, resolutions: [], aspectRatios: [],
    audioReferenceModes: ['reference', 'voice', 'soundtrack'],
    referenceLimits: { maxImages: 20, maxVideos: 5, maxAudio: 5, minVideoSeconds: 4, maxClipSeconds: 30 },
  },
};

it.each([
  ['Edit video', 'edit', 'Insert @Video1 in prompt'],
  ['Extend video', 'extend', 'Insert the previous video in prompt'],
])('opens %s directly from an eligible clip and clears it after closing', async (action, mode, tag) => {
  mediaService.listVideoModels.mockResolvedValueOnce({ models: [indexedVideo] });
  mediaService.listMedia.mockResolvedValue({ items: [
    { ...song, id: 'film', type: 'video', fileName: 'Film.mp4', mimeType: 'video/mp4', duration: 10 },
    { ...song, id: 'short', type: 'video', fileName: 'Short.mp4', mimeType: 'video/mp4', duration: 2 },
  ] });
  const user = userEvent.setup();
  render(<MemoryRouter><LibraryPage /></MemoryRouter>);
  await user.click(await screen.findByRole('button', { name: 'More actions for Short.mp4' }));
  expect(within(await screen.findByRole('menu')).queryByRole('menuitem', { name: action })).toBeNull();
  await user.keyboard('{Escape}');
  await user.click(screen.getByRole('button', { name: 'More actions for Film.mp4' }));
  await user.click(await screen.findByRole('menuitem', { name: action }));
  const composer = within(await screen.findByRole('dialog', { name: 'Create video' }));
  expect(composer.getByLabelText('Task')).toHaveValue(mode);
  expect(composer.getByRole('button', { name: tag })).toBeVisible();
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await user.click(screen.getByRole('button', { name: 'Create video' }));
  expect(screen.queryByRole('list', { name: 'Selected media' })).toBeNull();
});

it('starts a video with a saved audio reference and offers soundtrack controls', async () => {
  mediaService.listVideoModels.mockResolvedValueOnce({ models: [indexedVideo] });
  mediaService.listMedia.mockResolvedValue({ items: [song] });
  const user = userEvent.setup();
  render(<MemoryRouter><LibraryPage /></MemoryRouter>);
  await user.click(await screen.findByRole('button', { name: 'More actions for song.mp3' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Use in video' }));
  expect(await screen.findByLabelText('Audio reference')).toHaveValue('reference');
  expect(screen.getByRole('option', { name: 'Copy soundtrack' })).toBeInTheDocument();
});

it('loads a library image into a supported editor while keeping the chat action available', async () => {
  const model = {
    id: 'meta/muse-image-2.0', provider: 'Meta', displayName: 'Muse Image 2',
    capabilities: { referenceTagPrefix: '@Image' },
  };
  mediaService.listImageModels.mockResolvedValueOnce({ models: [model] });
  imageService.getEditingCapabilities.mockResolvedValueOnce({
    enabled: true,
    models: [{ ...model, inputFormats: ['image/png'], maxInputImages: 10, maxOutputImages: 10 }],
    limits: { maxInputImages: 3, maxOutputImages: 1, maxInputBytes: 10000, maxTotalInputBytes: 20000 },
  });
  mediaService.listMedia.mockResolvedValue({ items: [
    { id: 'poster', type: 'image', fileName: 'Poster.png', mimeType: 'image/png', origin: 'uploaded', fileSize: 3100 },
  ] });
  const user = userEvent.setup();
  render(<MemoryRouter><LibraryPage /></MemoryRouter>);
  await user.click(await screen.findByRole('button', { name: 'More actions for Poster.png' }));
  expect(await screen.findByRole('menuitem', { name: 'Edit in chat' })).toBeVisible();
  await user.click(screen.getByRole('menuitem', { name: 'Edit image' }));
  const composer = within(await screen.findByRole('dialog', { name: 'Create image' }));
  expect(composer.getByRole('button', { name: 'Insert @Image1 in prompt' })).toBeVisible();
  expect(composer.getByRole('list', { name: 'Selected media' })).toHaveTextContent('Poster.png');
  expect(composer.getByRole('button', { name: 'Save as new image' })).toBeDisabled();
});
