import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import type { VideoGenerationModelInfo } from '@gaia-framework/browser-sdk';
import VideoComposer from './VideoComposer';

vi.mock('../../hooks/useNotifications', () => ({ useNotifications: () => ({ createNotification: vi.fn() }) }));

const service = vi.hoisted(() => ({
  listMedia: vi.fn(),
  generateVideo: vi.fn(),
  uploadImage: vi.fn(),
  uploadRecording: vi.fn(),
}));
vi.mock('../../hooks/useServices', () => ({ useServices: () => ({
  mediaService: service,
  libraryRenderService: { generate: (params: unknown, controller: AbortController) => service.generateVideo(params, controller.signal) },
}) }));
vi.mock('../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'dark' }) }));

async function chooseSavedMedia(user: ReturnType<typeof userEvent.setup>, name: string | RegExp) {
  await user.click(await screen.findByRole('combobox', { name: 'Saved media' }));
  await user.click(await screen.findByRole('option', { name }));
}

const videoRange = { min: 4, max: 30, default: 10 };
const muse: VideoGenerationModelInfo = {
  type: 'video', provider: 'Meta', id: 'meta/muse-video-2.0', providerModel: 'muse-video-2.0', displayName: 'Muse Video 2',
  capabilities: {
    textToVideo: true, imageToVideo: true, referenceImages: true, firstLastFrames: false,
    maxReferences: 31, videoEditing: true, videoExtension: true, durationControl: true,
    durationSeconds: { textToVideo: videoRange, imageToVideo: videoRange },
    resolutions: ['720p'], aspectRatios: ['16:9', '9:16'], extensionUsesFirstVideo: true,
    audioAlwaysOn: true, audioReferenceModes: ['reference', 'voice', 'soundtrack'], referenceTagStyle: 'indexed',
    uploadPartBytes: 1024, maxVideoUploadBytes: 65536, maxAudioUploadBytes: 16384,
    referenceLimits: {
      maxImages: 20, maxVideos: 5, maxAudio: 5, maxClipSeconds: 30, minVideoSeconds: 4, standaloneLastFrame: false,
      maxAudioBytes: 16384, maxTotalBytes: 65536,
      audioMimeTypes: ['audio/mpeg', 'audio/wav', 'audio/mp4', 'audio/ogg', 'audio/webm', 'audio/flac'],
    },
  },
};

const clip = { id: 'clip', type: 'video', fileName: 'Harbor.mp4', mimeType: 'video/mp4', fileSize: 1024, duration: 10 };
const voice = { id: 'voice', type: 'audio', fileName: 'Voice.wav', mimeType: 'audio/wav', fileSize: 1024 };

it('offers compatible uploads and accepts advertised saved formats beyond the resumable uploader', async () => {
  const user = userEvent.setup();
  const audio = { ...voice, id: 'music', fileName: 'Music.m4a', mimeType: 'audio/mp4' };
  service.uploadRecording.mockResolvedValueOnce(audio);
  service.listMedia.mockResolvedValue({ items: [
    { ...voice, fileName: 'Vocal.flac', mimeType: 'audio/flac' },
    { ...clip, fileName: 'Film.mov', mimeType: 'video/quicktime' },
  ] });
  render(<VideoComposer models={[muse]} onClose={vi.fn()} />);

  const uploader = screen.getByLabelText<HTMLInputElement>('Upload reference audio');
  expect(uploader.accept).toContain('.m4a');
  expect(uploader.accept).toContain('.webm');
  expect(uploader.accept).toContain('.ogg');
  expect(uploader.accept).not.toContain('.flac');
  const file = new File(['test'], 'Music.m4a', { type: 'audio/mp4' });
  await user.upload(uploader, file);
  expect(service.uploadRecording).toHaveBeenCalledWith(file, 'audio/mp4', 1024, expect.any(AbortSignal), expect.any(Function));
  await chooseSavedMedia(user, /^Vocal\.flac/);
  await chooseSavedMedia(user, /^Film\.mov/);
  expect(screen.getByRole('button', { name: 'Insert @Audio2 in prompt' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Insert @Video1 in prompt' })).toBeVisible();
});

it('uploads clips and voice references, labels inputs independently and sends an ordered edit', async () => {
  const user = userEvent.setup();
  const onUploaded = vi.fn();
  service.listMedia.mockResolvedValue({ items: [{ type: 'image', id: 'sail', fileName: 'Sail.png', mimeType: 'image/png' }] });
  service.generateVideo.mockResolvedValue({ media: [{ id: 'new', signedUrl: '/video.mp4' }] });
  service.uploadRecording.mockResolvedValueOnce(clip).mockResolvedValueOnce(voice);
  render(<VideoComposer models={[muse]} onClose={vi.fn()} onUploaded={onUploaded} />);
  await user.selectOptions(screen.getByLabelText('Task'), 'edit');
  expect(screen.getByLabelText('Duration')).toHaveDisplayValue('10 seconds');
  expect(screen.queryByLabelText('Generate soundtrack')).toBeNull();
  expect(screen.queryByLabelText('Audio reference')).toBeNull();
  const mp4 = new File(['clip'], 'Harbor.mp4', { type: 'video/mp4' });
  const wav = new File(['voice'], 'Voice.wav', { type: 'audio/wav' });
  await user.upload(screen.getByLabelText('Upload reference video'), mp4);
  await chooseSavedMedia(user, /^Sail\.png/);
  await user.upload(screen.getByLabelText('Upload reference audio'), wav);
  expect(onUploaded).toHaveBeenCalledTimes(2);
  expect(service.uploadRecording).toHaveBeenCalledWith(wav, 'audio/wav', 1024, expect.any(AbortSignal), expect.any(Function));
  await user.selectOptions(await screen.findByLabelText('Audio reference'), 'voice');
  await user.type(screen.getByLabelText('Prompt'), 'Restyle @Video1 like @Image1 with ');
  await user.click(screen.getByRole('button', { name: 'Insert @Audio1 in prompt' }));
  await user.selectOptions(screen.getByLabelText('Duration'), '30');
  await user.selectOptions(screen.getByLabelText('Aspect ratio'), '9:16');
  await user.click(screen.getByRole('button', { name: 'Generate video' }));
  expect(service.generateVideo).toHaveBeenLastCalledWith({
    model: muse.id, prompt: 'Restyle @Video1 like @Image1 with @Audio1', operation: 'edit',
    duration: 30, aspectRatio: '9:16', audioReferenceMode: 'voice',
    references: ['clip', 'sail', 'voice'].map(mediaId => ({ mediaId, role: 'reference' })),
  }, expect.any(AbortSignal));
  expect(await screen.findByLabelText('Generated video')).toBeVisible();
});

it('can keep the original soundtrack on edit without submitting a conflicting voice option', async () => {
  const user = userEvent.setup();
  service.listMedia.mockResolvedValue({ items: [clip, voice] });
  service.generateVideo.mockResolvedValue({ media: [{ id: 'new', signedUrl: '/video.mp4' }] });
  render(<VideoComposer models={[muse]} onClose={vi.fn()} />);
  await chooseSavedMedia(user, /^Harbor\.mp4/);
  await chooseSavedMedia(user, /^Voice\.wav/);
  expect(screen.queryByRole('option', { name: 'Keep original audio' })).toBeNull();
  await user.selectOptions(screen.getByLabelText('Task'), 'edit');
  await user.selectOptions(screen.getByLabelText('Audio reference'), 'voice');
  await user.selectOptions(screen.getByLabelText('Audio reference'), 'original');
  await user.selectOptions(screen.getByLabelText('Task'), 'extend');
  expect(screen.getByLabelText('Audio reference')).toHaveValue('reference');
  expect(screen.queryByRole('option', { name: 'Keep original audio' })).toBeNull();
  await user.selectOptions(screen.getByLabelText('Task'), 'edit');
  await user.selectOptions(screen.getByLabelText('Audio reference'), 'original');
  await user.click(screen.getByRole('button', { name: 'Remove Voice.wav' }));
  await user.type(screen.getByLabelText('Prompt'), 'Paint the boat blue');
  await user.click(screen.getByRole('button', { name: 'Generate video' }));
  expect(service.generateVideo).toHaveBeenLastCalledWith({
    model: muse.id, prompt: "Paint the boat blue\nKeep @Video1's original audio unchanged.", operation: 'edit',
    duration: 10, references: [{ mediaId: clip.id, role: 'reference' }],
  }, expect.any(AbortSignal));
  expect(await screen.findByLabelText('Generated video')).toBeVisible();
});

it.each([
  ['voice', '\nThe speaker uses the voice from @Audio1.'],
  ['soundtrack', '\nCopy the audio from @Audio1 as is.'],
])('reserves space for the %s direction without changing the draft', async (mode, direction) => {
  const user = userEvent.setup();
  service.listMedia.mockResolvedValue({ items: [voice] });
  render(<VideoComposer models={[muse]} onClose={vi.fn()} />);
  await chooseSavedMedia(user, /^Voice\.wav/);
  const prompt = screen.getByLabelText('Prompt');
  const generate = screen.getByRole('button', { name: 'Generate video' });
  const limit = 'a'.repeat(32_000 - direction.length);

  fireEvent.change(prompt, { target: { value: limit + 'b' } });
  expect(generate).toBeEnabled();
  await user.selectOptions(screen.getByLabelText('Audio reference'), mode);
  expect(generate).toBeDisabled();
  expect(screen.getByText(/Shorten the prompt/)).toBeVisible();
  expect(prompt).toHaveValue(limit + 'b');

  fireEvent.change(prompt, { target: { value: limit } });
  expect(generate).toBeEnabled();
  if (mode === 'soundtrack') {
    fireEvent.change(prompt, { target: { value: limit + direction } });
    expect(generate).toBeEnabled();
  }
});

it('distinguishes the previous clip from reference videos and prevents soundtrack copying in a continuation', async () => {
  const user = userEvent.setup();
  service.listMedia.mockResolvedValue({ items: [clip, { ...clip, id: 'next', fileName: 'Other.mp4' }, voice] });
  service.generateVideo.mockResolvedValue({ media: [{ id: 'new', signedUrl: '/video.mp4' }] });
  render(<VideoComposer models={[muse]} onClose={vi.fn()} />);
  await chooseSavedMedia(user, /^Harbor\.mp4/);
  await chooseSavedMedia(user, /^Other\.mp4/);
  await chooseSavedMedia(user, /^Voice\.wav/);
  await user.selectOptions(screen.getByLabelText('Audio reference'), 'soundtrack');
  expect(screen.getByRole('button', { name: 'Insert @Video2 in prompt' })).toBeVisible();
  await user.selectOptions(screen.getByLabelText('Task'), 'extend');
  expect(screen.getByRole('button', { name: 'Insert the previous video in prompt' })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Insert @Video2 in prompt' })).toBeNull();
  expect(screen.queryByRole('option', { name: 'Copy soundtrack' })).toBeNull();
  expect(screen.getByLabelText('Audio reference')).toHaveValue('reference');
  await user.type(screen.getByLabelText('Prompt'), 'Continue the previous video using @Video1');
  await user.click(screen.getByRole('button', { name: 'Generate video' }));
  expect(service.generateVideo).toHaveBeenLastCalledWith({
    model: muse.id, prompt: 'Continue the previous video using @Video1', operation: 'extend', duration: 10,
    references: ['clip', 'next', 'voice'].map(mediaId => ({ mediaId, role: 'reference' })),
  }, expect.any(AbortSignal));
  expect(await screen.findByLabelText('Video extension')).toBeVisible();
});

it('keeps video and audio mentions bound to the same media across edit, extend and removal', async () => {
  const user = userEvent.setup();
  const other = { ...clip, id: 'next', fileName: 'Other.mp4' };
  service.listMedia.mockResolvedValue({ items: [clip, other, voice] });
  render(<VideoComposer models={[muse]} onClose={vi.fn()} />);
  await chooseSavedMedia(user, /^Harbor/);
  await chooseSavedMedia(user, /^Other/);
  await chooseSavedMedia(user, /^Voice/);
  const task = screen.getByLabelText('Task');
  await user.selectOptions(task, 'edit');
  const prompt = screen.getByLabelText('Prompt');
  await user.type(prompt, 'Edit @Video1 like @Video2 with @Audio1');
  await user.selectOptions(task, 'extend');
  expect(prompt).toHaveValue('Edit the previous video like @Video1 with @Audio1');
  await user.selectOptions(task, 'edit');
  expect(prompt).toHaveValue('Edit @Video1 like @Video2 with @Audio1');

  await user.click(screen.getByRole('button', { name: 'Remove Harbor.mp4' }));
  expect(prompt).toHaveValue('Edit [removed video] like @Video1 with @Audio1');
  expect(screen.getByText(/Replace \[removed video\]/)).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Insert @Video1 in prompt' }));
  expect(prompt).toHaveValue('Edit @Video1 like @Video1 with @Audio1');
});

it('blocks removed voice instructions until an explicit replacement is chosen', async () => {
  const user = userEvent.setup();
  service.listMedia.mockResolvedValue({ items: [voice, { ...voice, id: 'two', fileName: 'Other.wav' }] });
  render(<VideoComposer models={[muse]} onClose={vi.fn()} />);
  await chooseSavedMedia(user, /^Voice/);
  await chooseSavedMedia(user, /^Other/);
  await user.selectOptions(screen.getByLabelText('Audio reference'), 'voice');
  const prompt = screen.getByLabelText('Prompt');
  await user.type(prompt, 'Match @Audio1 and mix in @Audio2');
  await user.click(screen.getByRole('button', { name: 'Remove Voice.wav' }));
  expect(screen.getByLabelText('Audio reference')).toHaveValue('reference');
  expect(prompt).toHaveValue('Match [removed audio] and mix in @Audio1');
  const submit = screen.getByRole('button', { name: 'Generate video' });
  expect(submit).toBeDisabled();
  await user.click(screen.getByRole('button', { name: 'Insert @Audio1 in prompt' }));
  expect(prompt).toHaveValue('Match @Audio1 and mix in @Audio1');
  expect(submit).toBeEnabled();
});

it('rechecks audio formats and remembers tag bindings while switched away from an indexed model', async () => {
  const user = userEvent.setup();
  const other: VideoGenerationModelInfo = {
    ...muse, id: 'other/video', provider: 'Other',
    capabilities: {
      ...muse.capabilities!, referenceTagStyle: undefined, audioReferenceModes: undefined,
      referenceLimits: { ...muse.capabilities!.referenceLimits!, audioMimeTypes: ['audio/wav'] },
    },
  };
  const music = { ...voice, id: 'music', fileName: 'Music.m4a', mimeType: 'audio/mp4' };
  service.listMedia.mockResolvedValue({ items: [voice, music] });
  render(<VideoComposer models={[muse, other]} onClose={vi.fn()} />);
  await chooseSavedMedia(user, /^Music/);
  await chooseSavedMedia(user, /^Voice/);
  const prompt = screen.getByLabelText('Prompt');
  await user.type(prompt, 'Mix @Audio1 with @Audio2');
  await user.selectOptions(screen.getByLabelText('Provider'), 'Other');
  expect(screen.getByText(/Remove unsupported references/)).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Remove Music.m4a' }));
  expect(screen.getByText(/Switch back to a model/)).toBeVisible();
  await user.selectOptions(screen.getByLabelText('Provider'), 'Meta');
  expect(prompt).toHaveValue('Mix [removed audio] with @Audio1');
  expect(screen.getByRole('button', { name: 'Generate video' })).toBeDisabled();
});

it('validates video duration and indexed tags before submission, and resets audio features on provider change', async () => {
  const user = userEvent.setup();
  const other: VideoGenerationModelInfo = { ...muse, id: 'other/video', provider: 'Other', capabilities: undefined };
  service.listMedia.mockResolvedValue({ items: [{ ...clip, duration: 2 }, voice] });
  render(<VideoComposer models={[muse, other]} onClose={vi.fn()} />);
  await user.type(screen.getByLabelText('Prompt'), 'A boat with @Audio1');
  const submit = screen.getByRole('button', { name: 'Generate video' });
  expect(submit).toBeDisabled();
  await chooseSavedMedia(user, /^Voice\.wav/);
  await user.selectOptions(screen.getByLabelText('Audio reference'), 'soundtrack');
  expect(submit).toBeEnabled();
  await chooseSavedMedia(user, /^Harbor\.mp4/);
  expect(screen.getByText(/at least 4 seconds long/)).toBeVisible();
  expect(submit).toBeDisabled();
  await user.click(screen.getByRole('button', { name: 'Remove Harbor.mp4' }));
  await user.selectOptions(screen.getByLabelText('Provider'), 'Other');
  expect(screen.queryByLabelText('Audio reference')).toBeNull();
  expect(screen.queryByLabelText('Upload reference video')).toBeNull();
  expect(submit).toBeDisabled();
  await user.selectOptions(screen.getByLabelText('Provider'), 'Meta');
  expect(screen.getByLabelText('Audio reference')).toHaveValue('reference');
});

it('sends soundtrack reuse with a saved audio clip and enforces video-only cumulative duration', async () => {
  const user = userEvent.setup();
  service.listMedia.mockResolvedValue({
    items: [clip, { ...clip, id: 'long', fileName: 'Long.mp4', duration: 21 }, { ...voice, duration: 60 }],
  });
  service.generateVideo.mockResolvedValue({ media: [{ id: 'new', signedUrl: '/video.mp4' }] });
  render(<VideoComposer models={[muse]} onClose={vi.fn()} />);
  await chooseSavedMedia(user, /^Harbor\.mp4/);
  await chooseSavedMedia(user, /^Long\.mp4/);
  await chooseSavedMedia(user, /^Voice\.wav/);
  await user.selectOptions(screen.getByLabelText('Audio reference'), 'soundtrack');
  await user.type(screen.getByLabelText('Prompt'), 'Lakeside');
  const submit = screen.getByRole('button', { name: 'Generate video' });
  expect(submit).toBeDisabled();
  expect(screen.getByText(/Use up to 30 seconds/)).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Remove Long.mp4' }));
  await user.click(submit);
  expect(service.generateVideo).toHaveBeenLastCalledWith({
    model: muse.id, prompt: 'Lakeside', duration: 10, audioReferenceMode: 'soundtrack',
    references: ['clip', 'voice'].map(mediaId => ({ mediaId, role: 'reference' })),
  }, expect.any(AbortSignal));
});

it('shows saved, uploaded and pasted images as thumbnail rows and submits their media IDs', async () => {
  service.listMedia.mockResolvedValue({
    items: [{ id: 'legacy', fileName: `1-${'a'.repeat(64)}.png`, type: 'image', signedUrl: '/legacy.png' }],
  });
  service.uploadImage.mockImplementation(async (file: File) => ({
    id: file.name, type: 'image', fileName: file.name, signedUrl: `/${file.name}`,
  }));
  service.generateVideo.mockResolvedValue({ media: [{ id: 'video', signedUrl: '/video.mp4' }] });
  const onUploaded = vi.fn();
  const user = userEvent.setup();
  render(<VideoComposer onClose={() => {}} onGenerated={() => {}} onUploaded={onUploaded} models={[{
    id: 'sand-ai/magi-2', provider: 'Sand AI', providerModel: 'magi-2', displayName: 'MAGI-2', type: 'video',
    capabilities: {
      aspectRatios: ['16:9'], resolutions: [], textToVideo: true, imageToVideo: true,
      referenceImages: true, firstLastFrames: false, maxReferences: 4,
      videoEditing: false, videoExtension: false, durationControl: false,
    },
  }]} />);

  const picker = await screen.findByRole('combobox', { name: 'Saved media' });
  await user.type(picker, 'missing');
  expect(await screen.findByText('No matches in loaded media')).toBeVisible();
  await user.clear(picker);
  await user.type(picker, 'aaaa');
  expect(await screen.findByRole('listbox', { name: 'Saved media' })).toBeVisible();
  expect(await screen.findByRole('option', { name: 'Saved image' })).toBeVisible();
  await user.keyboard('{ArrowDown}{Enter}');
  expect(picker).toHaveValue('');
  const list = within(screen.getByRole('list', { name: 'Selected media' }));
  expect(list.getByText('Saved image')).toBeVisible();
  expect(list.queryByText(/a{40}/)).not.toBeInTheDocument();
  await user.upload(screen.getByLabelText('Upload reference images'), new File(['upload'], 'companion.png', { type: 'image/png' }));
  expect(await list.findByText('companion.png')).toBeVisible();
  await user.click(screen.getByLabelText('Prompt'));
  await user.paste('Animate the companion.');
  fireEvent.paste(screen.getByLabelText('Prompt'), {
    clipboardData: { files: [new File(['clipboard'], 'design.png', { type: 'image/png' })] },
  });
  expect(await list.findByText('design.png')).toBeVisible();
  expect(list.getAllByRole('listitem')).toHaveLength(3);
  expect(onUploaded).toHaveBeenCalledTimes(2);
  await user.click(list.getByRole('button', { name: 'Remove Saved image' }));
  await user.click(screen.getByRole('button', { name: 'Generate video' }));

  expect(service.generateVideo).toHaveBeenLastCalledWith(expect.objectContaining({
    prompt: 'Animate the companion.',
    references: [
      { mediaId: 'companion.png', role: 'reference' },
      { mediaId: 'design.png', role: 'reference' },
    ],
  }), expect.any(AbortSignal));
});

it('keeps an end frame on model change and sends it only when supported', async () => {
  service.listMedia.mockResolvedValue({
    items: [{ id: 'photo', fileName: 'Lake.png', type: 'image' }],
  });
  const models = ['Wan', 'HappyWan'].map((name) => ({
    id: name,
    provider: 'Alibaba Cloud',
    type: 'video' as const,
    providerModel: name,
    displayName: name,
    capabilities: {
      aspectRatios: ['adaptive'],
      resolutions: ['480p'],
      maxDuration: name === 'HappyWan' ? 45 : 30,
      textToVideo: true,
      imageToVideo: true,
      referenceImages: true,
      firstLastFrames: true,
      maxReferences: 20,
      videoEditing: true,
      videoExtension: true,
      durationControl: true,
      outputAudio: true,
      referenceLimits: {
        maxImages: 10,
        maxVideos: 5,
        maxAudio: 5,
        maxClipSeconds: 15,
        standaloneLastFrame: name === 'HappyWan',
      },
    },
  }));
  service.generateVideo.mockResolvedValue({ media: [{ id: 'result', signedUrl: '/result.mp4' }] });
  const generated = vi.fn();
  render(<VideoComposer models={models} onClose={() => {}} onGenerated={generated} />);
  const user = userEvent.setup();
  await user.selectOptions(await screen.findByLabelText('Video model'), 'HappyWan');
  await user.selectOptions(screen.getByLabelText('Duration'), '45');
  await user.click(screen.getByRole('checkbox', { name: 'Generate soundtrack' }));
  await user.selectOptions(screen.getByLabelText('Task'), 'frames');
  await chooseSavedMedia(user, 'Lake.png');
  await user.selectOptions(screen.getByLabelText('Role for Lake.png'), 'lastFrame');
  await user.type(screen.getByLabelText('Prompt'), 'End at the lake.');
  await user.selectOptions(screen.getByLabelText('Video model'), 'Wan');
  expect(screen.getByLabelText('Duration')).toHaveDisplayValue('45 seconds (unavailable)');
  expect(screen.getByText('This model requires a start frame.')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Generate video' })).toBeDisabled();
  await user.selectOptions(screen.getByLabelText('Video model'), 'HappyWan');
  await user.click(screen.getByRole('button', { name: 'Generate video' }));
  expect(service.generateVideo).toHaveBeenCalledWith(
    expect.objectContaining({
      duration: 45,
      audio: false,
      references: [{ role: 'lastFrame', mediaId: 'photo' }],
      model: 'HappyWan',
      resolution: '480p',
      aspectRatio: 'adaptive',
    }),
    expect.any(AbortSignal),
  );
  expect(await screen.findByLabelText('Generated video')).toHaveAttribute('src', '/result.mp4');
  expect(generated).toHaveBeenCalledOnce();
});

it('groups models by provider and submits only controls accepted by the selected model', async () => {
  const user = userEvent.setup();
  service.listMedia.mockResolvedValue({ items: [] });
  service.generateVideo.mockResolvedValue({ media: [{ id: 'saved', signedUrl: '/saved.mp4' }] });
  const base = { type: 'video' as const, providerModel: 'fixture' };
  const models = [
    {
      ...base,
      provider: 'Alibaba Cloud',
      id: 'alibaba/happyhorse-1.1-t2v',
      displayName: 'HappyHorse',
    },
    { ...base, provider: 'Azure', id: 'azure/sora-2', displayName: 'Sora 2' },
    ...[
      ['Together AI', 'togetherai/ByteDance/Seedance-1.0-lite'],
      ['Google', 'google/veo'],
      ['Vertex AI', 'vertex/veo'],
    ].map(([provider, id]) => ({ ...base, provider, id, displayName: 'Video model' })),
    {
      ...base,
      provider: 'MiniMax',
      id: 'minimax/MiniMax-H3',
      displayName: 'H3',
      capabilities: {
        textToVideo: true,
        imageToVideo: true,
        referenceImages: true,
        firstLastFrames: true,
        maxReferences: 4,
        videoEditing: false,
        videoExtension: false,
        durationControl: false,
        resolutions: [],
        aspectRatios: ['16:9', '9:16'],
      },
    },
  ];
  render(<VideoComposer models={models} onClose={() => {}} onGenerated={() => {}} />);
  await user.type(screen.getByLabelText('Prompt'), 'Waves at sunrise');
  for (const [provider, id] of [
    ['Alibaba Cloud', 'alibaba/happyhorse-1.1-t2v'],
    ['Azure', 'azure/sora-2'],
    ['Together AI', 'togetherai/ByteDance/Seedance-1.0-lite'],
    ['Google', 'google/veo'],
    ['Vertex AI', 'vertex/veo'],
    ['MiniMax', 'minimax/MiniMax-H3'],
  ]) {
    await user.selectOptions(screen.getByLabelText('Provider', { exact: true }), provider);
    expect(screen.queryByLabelText('Duration')).toBeNull();
    expect(screen.getByLabelText('Video model')).toHaveValue(id);
    await user.click(screen.getByRole('button', { name: 'Generate video' }));
    expect(service.generateVideo).toHaveBeenLastCalledWith(
      { model: id, prompt: 'Waves at sunrise' },
      expect.any(AbortSignal),
    );
    await user.click(await screen.findByRole('button', { name: 'Create another' }));
  }
});

it('opens on a reference-capable model while keeping the provider�s text-only model selectable', async () => {
  const base = { provider: 'Google', type: 'video' as const };
  const models = [
    { ...base, id: 'veo', providerModel: 'veo', displayName: 'Veo' },
    {
      ...base,
      id: 'omni',
      providerModel: 'omni',
      displayName: 'Omni',
      capabilities: {
        textToVideo: true,
        imageToVideo: true,
        referenceImages: true,
        firstLastFrames: true,
        maxReferences: 4,
        videoEditing: false,
        videoExtension: false,
        durationControl: false,
        resolutions: [],
        aspectRatios: [],
      },
    },
  ];
  service.listMedia.mockResolvedValue({ items: [] });
  render(<VideoComposer models={models} onClose={() => {}} onGenerated={() => {}} />);
  const picker = screen.getByLabelText('Video model');
  expect(picker).toHaveValue('omni');
  await userEvent.selectOptions(picker, 'veo');
  expect(picker).toHaveValue('veo');
});

it('announces long requests, prevents duplicate submissions, and stops waiting without retrying', async () => {
  service.listMedia.mockResolvedValue({ items: [] });
  const cancel = vi.fn();
  service.generateVideo.mockImplementationOnce(
    (_params, signal: AbortSignal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          cancel();
          reject(new Error('Cancelled'));
        });
      }),
  );
  const user = userEvent.setup();
  const generated = vi.fn();
  render(
    <VideoComposer
      models={[
        {
          id: 'alibaba/happywan',
          provider: 'Alibaba Cloud',
          type: 'video',
          providerModel: 'happywan',
          displayName: 'HappyWan',
        },
      ]}
      onClose={() => {}}
      onGenerated={generated}
    />,
  );
  const start = screen.getByRole('button', { name: 'Generate video' });
  expect(start).toBeDisabled();
  await user.type(screen.getByLabelText('Prompt'), 'Follow the sailboat');
  const before = service.generateVideo.mock.calls.length;
  await user.click(start);
  expect(screen.getByRole('button', { name: 'Continue in background' })).toBeEnabled();
  expect(screen.getByRole('status')).toHaveTextContent('Check the Media Library');
  await user.click(screen.getByRole('button', { name: 'Stop waiting' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'submitted generation may still finish',
  );
  expect(screen.getByLabelText('Prompt')).toHaveValue('Follow the sailboat');
  expect(cancel).toHaveBeenCalledOnce();
  expect(generated).not.toHaveBeenCalled();
  expect(service.generateVideo.mock.calls.length - before).toBe(1);
});

it.each([
  { code: undefined, expected: 'Sign in again' },
  { code: 'video_provider_rejected', expected: 'provider rejected its configured credential' },
])('explains the 401 for $code and preserves the prompt', async ({ code, expected }) => {
  service.listMedia.mockResolvedValue({ items: [] });
  service.generateVideo.mockRejectedValueOnce(
    Object.assign(new Error('Authentication required.'), { status: 401, code }),
  );
  render(
    <VideoComposer
      models={[
        {
          id: 'azure/sora-2',
          provider: 'Azure',
          type: 'video',
          providerModel: 'sora-2',
          displayName: 'Sora 2',
        },
      ]}
      onClose={() => {}}
      onGenerated={() => {}}
    />,
  );
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Prompt'), 'Lakeside sunrise');
  await user.click(screen.getByRole('button', { name: 'Generate video' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(expected);
  expect(screen.getByLabelText('Prompt')).toHaveValue('Lakeside sunrise');
});
it('labels the saved HappyWan extension and keeps its meaning when switching tasks', async () => {
  const user = userEvent.setup();
  service.listMedia.mockResolvedValue({
    items: [{ id: 'source', fileName: 'Sail.mp4', type: 'video' }],
  });
  service.generateVideo.mockResolvedValue({ media: [{ id: 'new', signedUrl: '/extension.mp4' }] });
  render(
    <VideoComposer
      models={[
        {
          id: 'alibaba/happywan',
          provider: 'Alibaba Cloud',
          providerModel: 'happywan',
          displayName: 'HappyWan',
          type: 'video',
          capabilities: {
            textToVideo: true,
            imageToVideo: true,
            referenceImages: true,
            firstLastFrames: true,
            maxReferences: 70,
            videoEditing: true,
            videoExtension: true,
            extensionVideoOnly: true,
            durationControl: true,
            maxDuration: 45,
            aspectRatios: ['adaptive'],
            resolutions: ['480p'],
            referenceLimits: {
              maxImages: 50,
              maxVideos: 10,
              maxAudio: 10,
              maxClipSeconds: 30,
              standaloneLastFrame: true,
            },
          },
        },
      ]}
      onClose={() => {}}
      onGenerated={() => {}}
    />,
  );
  await user.selectOptions(screen.getByLabelText('Task'), 'extend');
  await chooseSavedMedia(user, 'Sail.mp4');
  await user.type(screen.getByLabelText('Prompt'), 'Continue the sailboat forward.');
  await user.click(screen.getByRole('button', { name: 'Generate video' }));
  expect(await screen.findByLabelText('Video extension')).toHaveAttribute('src', '/extension.mp4');
  expect(screen.getByText(/this download contains only the new segment/)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Done' })).toHaveClass('btn-primary');
});

it('offers verified Q4 text lengths and sends saved start and end frames for animation', async () => {
  service.listMedia.mockResolvedValue({
    items: [{ id: 'sail', fileName: 'Sail.png', type: 'image' }, { id: 'end', fileName: 'Pier.png', type: 'image' }],
  });
  service.generateVideo.mockResolvedValue({ media: [{ id: 'clip', signedUrl: '/clip.mp4' }] });
  const model = {
    id: 'vidu/viduq4-preview', provider: 'Vidu', providerModel: 'viduq4-preview',
    type: 'video' as const, displayName: 'Vidu Q4 Preview',
    capabilities: {
      textToVideo: true, imageToVideo: true, referenceImages: true, firstLastFrames: true,
      maxReferences: 4, videoEditing: false, videoExtension: false, durationControl: true,
      resolutions: ['720p'], aspectRatios: ['16:9', '9:16'],
      durationSeconds: {
        textToVideo: { min: 5, max: 15, default: 5, allowedValues: [5, 10, 15] },
        imageToVideo: { min: 3, max: 16, default: 5 },
      },
    },
  };

  render(<VideoComposer models={[model]} onClose={() => {}} onGenerated={() => {}} />);
  const user = userEvent.setup();
  const duration = await screen.findByLabelText<HTMLSelectElement>('Duration');
  expect(Array.from(duration.options, (option) => option.value)).toEqual(['5', '10', '15']);
  await user.type(screen.getByLabelText('Prompt'), 'Follow the sailboat.');
  await user.selectOptions(duration, '10');
  await user.click(screen.getByRole('button', { name: 'Generate video' }));
  expect(service.generateVideo).toHaveBeenLastCalledWith(
    { model: model.id, prompt: 'Follow the sailboat.', duration: 10 }, expect.any(AbortSignal),
  );
  await screen.findByLabelText('Generated video');

  await user.click(screen.getByRole('button', { name: 'Create another' }));
  await user.selectOptions(screen.getByLabelText('Task'), 'frames');
  expect(screen.getByRole('button', { name: 'Generate video' })).toBeDisabled();
  await chooseSavedMedia(user, 'Sail.png');
  await chooseSavedMedia(user, 'Pier.png');
  expect(screen.queryByLabelText('Aspect ratio')).toBeNull();
  await user.selectOptions(duration, '16');
  await user.click(screen.getByRole('button', { name: 'Generate video' }));
  expect(service.generateVideo).toHaveBeenLastCalledWith({
    model: model.id, prompt: 'Follow the sailboat.', duration: 16,
    references: [{ mediaId: 'sail', role: 'firstFrame' }, { mediaId: 'end', role: 'lastFrame' }],
  }, expect.any(AbortSignal));
});

it('offers only a start frame for Vidu Q3 animation', async () => {
  service.listMedia.mockResolvedValue({
    items: [{ id: 'frame', fileName: 'Sail.png', type: 'image' }],
  });
  service.generateVideo.mockResolvedValue({ media: [{ id: 'clip', signedUrl: '/clip.mp4' }] });

  render(
    <VideoComposer
      models={[{
        id: 'vidu/viduq3-pro', provider: 'Vidu', providerModel: 'viduq3-pro',
        type: 'video', displayName: 'Q3 Pro',
        capabilities: {
          textToVideo: true, imageToVideo: true, firstLastFrames: false, referenceImages: false,
          videoEditing: false, videoExtension: false, durationControl: true, maxReferences: 1,
          durationSeconds: {
            textToVideo: { min: 1, max: 16, default: 5 },
            imageToVideo: { min: 1, max: 16, default: 5 },
          },
          resolutions: ['720p'], aspectRatios: ['16:9', '9:16'],
        },
      }]}
      onClose={() => {}}
      onGenerated={() => {}}
    />,
  );

  const user = userEvent.setup();
  expect(screen.queryByLabelText('Saved media')).toBeNull();
  await user.selectOptions(screen.getByLabelText('Task'), 'frames');
  await chooseSavedMedia(user, 'Sail.png');
  await user.type(screen.getByLabelText('Prompt'), 'Animate the sail.');
  await user.click(screen.getByRole('button', { name: 'Generate video' }));

  expect(service.generateVideo).toHaveBeenCalledWith(expect.objectContaining({
    model: 'vidu/viduq3-pro',
    references: [{ mediaId: 'frame', role: 'firstFrame' }],
  }), expect.any(AbortSignal));
});

it('keeps the output aspect ratio implicit for Ideogram frame inputs', async () => {
  service.listMedia.mockResolvedValue({ items: [{ id: 'poster', fileName: 'Harbor.png', type: 'image' }] });
  service.generateVideo.mockResolvedValue({ media: [{ id: 'clip', signedUrl: '/clip.mp4' }] });
  const model = {
    id: 'ideogram/seedance-2-5',
    provider: 'Ideogram',
    providerModel: 'seedance-2-5',
    displayName: 'Seedance 2.5',
    type: 'video' as const,
    capabilities: {
      textToVideo: true, imageToVideo: true, firstLastFrames: true, referenceImages: true,
      aspectRatios: ['adaptive', '16:9'], resolutions: ['480p'], maxReferences: 4,
      videoEditing: false, videoExtension: false, durationControl: false,
    },
  };
  render(<VideoComposer models={[model]} onClose={() => {}} onGenerated={() => {}} />);
  const user = userEvent.setup();
  expect(await screen.findByLabelText('Aspect ratio')).toHaveValue('adaptive');
  await user.selectOptions(screen.getByLabelText('Task'), 'frames');
  expect(screen.queryByLabelText('Aspect ratio')).toBeNull();
  await chooseSavedMedia(user, 'Harbor.png');
  await user.type(screen.getByLabelText('Prompt'), 'Animate the poster.');
  await user.click(screen.getByRole('button', { name: 'Generate video' }));
  expect(service.generateVideo).toHaveBeenLastCalledWith({
    model: 'ideogram/seedance-2-5',
    prompt: 'Animate the poster.',
    resolution: '480p',
    references: [{ role: 'firstFrame', mediaId: 'poster' }],
  }, expect.any(AbortSignal));
});

it('offers FLUX render modes and sends a single start frame with the chosen settings', async () => {
  const client = userEvent.setup();
  service.listMedia.mockResolvedValue({ items: [{ id: 'photo', fileName: 'Lake.png', type: 'image' }] });
  service.generateVideo.mockResolvedValue({ media: [{ id: 'saved', signedUrl: '/saved.mp4' }] });
  const range = { min: 5, max: 20, default: 5 };
  render(<VideoComposer onClose={() => {}} onGenerated={() => {}} models={[{
    type: 'video', providerModel: 'flux-3.1-video', provider: 'Black Forest Labs',
    id: 'blackforestlabs/flux-3.1-video', displayName: 'FLUX 3.1 Video',
    capabilities: {
      textToVideo: true, imageToVideo: true, referenceImages: true, firstLastFrames: false,
      videoEditing: true, videoExtension: false, startFrameOnly: true, durationControl: true,
      automaticDuration: true, renderModes: ['fast', 'quality'], maxReferences: 8,
      resolutions: ['720p', '1440p'], aspectRatios: ['adaptive', '2:1'],
      durationSeconds: { textToVideo: range, imageToVideo: range },
      referenceLimits: { maxImages: 8, maxVideos: 8, maxAudio: 8, maxClipSeconds: 20, clipLimitPerReference: true, standaloneLastFrame: false },
    },
  }]} />);
  expect(screen.getByLabelText('Duration')).toHaveDisplayValue('Automatic');
  expect(screen.queryByLabelText('Generate soundtrack')).not.toBeInTheDocument();
  await client.selectOptions(screen.getByLabelText('Task'), 'frames');
  await chooseSavedMedia(client, 'Lake.png');
  await client.selectOptions(screen.getByLabelText('Render mode'), 'fast');
  await client.selectOptions(screen.getByLabelText('Resolution'), '1440p');
  await client.selectOptions(screen.getByLabelText('Aspect ratio'), '2:1');
  await client.type(screen.getByLabelText('Prompt'), 'Animate the lake.');
  await client.click(screen.getByRole('button', { name: 'Generate video' }));
  expect(service.generateVideo).toHaveBeenCalledWith({
    model: 'blackforestlabs/flux-3.1-video', prompt: 'Animate the lake.', duration: -1,
    renderMode: 'fast', resolution: '1440p', aspectRatio: '2:1',
    references: [{ mediaId: 'photo', role: 'firstFrame' }],
  }, expect.any(AbortSignal));
  expect(await screen.findByLabelText('Generated video')).toHaveAttribute('src', '/saved.mp4');
});
