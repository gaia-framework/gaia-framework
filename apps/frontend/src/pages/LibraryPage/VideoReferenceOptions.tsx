import { Form } from 'react-bootstrap';
import type { GenerateVideoParams, MediaDto, VideoGenerationModelInfo } from '@gaia-framework/browser-sdk';
import { formatBytes, IMAGE_UPLOAD_TYPES } from './mediaPresentation';

type Capabilities = NonNullable<VideoGenerationModelInfo['capabilities']>;
type Limits = NonNullable<Capabilities['referenceLimits']>;
type AudioMode = NonNullable<GenerateVideoParams['audioReferenceMode']>;
export type AudioChoice = AudioMode | 'original';
export type VideoStart = {
  media: MediaDto;
  model: VideoGenerationModelInfo;
  mode: 'reference' | 'edit' | 'extend';
};

const modes = {
  reference: 'Use as reference',
  voice: 'Match voice',
  soundtrack: 'Copy soundtrack',
  original: 'Keep original audio',
};

export function supportsReference(media: MediaDto, caps: Capabilities) {
  if (caps.referenceTagStyle !== 'indexed' && (media.type === 'image' || !media.mimeType)) return true;
  if (media.type === 'video') return ['video/mp4', 'video/quicktime'].includes(media.mimeType);
  if (media.type === 'audio') {
    return (caps.referenceLimits?.audioMimeTypes ?? ['audio/wav', 'audio/mpeg']).includes(media.mimeType);
  }
  return media.type === 'image' && (IMAGE_UPLOAD_TYPES.includes(media.mimeType) || media.mimeType === 'image/gif');
}

export function referenceIssue(references: MediaDto[], caps: Capabilities, limits: Limits) {
  if (references.some(item => !supportsReference(item, caps))) {
    return 'Remove unsupported references. Use MP4 or MOV for video, or choose a compatible recording.';
  }
  if (limits.maxTotalBytes && references.reduce((sum, item) => sum + item.fileSize, 0) > limits.maxTotalBytes) {
    return `Keep all references under ${formatBytes(limits.maxTotalBytes)} in total.`;
  }

  const audio = references.filter(item => item.type === 'audio');
  if (limits.maxAudioBytes && audio.reduce((sum, item) => sum + item.fileSize, 0) > limits.maxAudioBytes) {
    return `Keep audio references under ${formatBytes(limits.maxAudioBytes)} in total.`;
  }

  const videos = references.filter(item => item.type === 'video');
  const minimum = limits.minVideoSeconds;
  if (minimum && videos.some(item => item.duration != null && item.duration < minimum)) {
    return `Each input video must be at least ${minimum} seconds long.`;
  }
  if (minimum && videos.reduce((sum, item) => sum + (item.duration ?? 0), 0) > limits.maxClipSeconds) {
    return `Use up to ${limits.maxClipSeconds} seconds of video in total.`;
  }
  return '';
}

export function videoShortcuts(media: MediaDto, models: VideoGenerationModelInfo[]) {
  const actions: { label: string; start: VideoStart }[] = [];
  if (media.status && media.status !== 'ready') return actions;

  function add(label: string, mode: VideoStart['mode'], supports: (caps: Capabilities) => boolean) {
    const model = models.find(({ capabilities: caps }) =>
      caps?.referenceImages && caps.maxReferences > 0 && supports(caps) &&
      (!caps.referenceLimits || !referenceIssue([media], caps, caps.referenceLimits)),
    );
    if (model) actions.push({ label, start: { media, model, mode } });
  }

  if (media.type === 'image' && IMAGE_UPLOAD_TYPES.includes(media.mimeType)) {
    add('Use in video', 'reference', caps => (caps.referenceLimits?.maxImages ?? 1) > 0);
  }
  if (media.type === 'audio') {
    add('Use in video', 'reference', caps => !!caps.audioReferenceModes?.length && !!caps.referenceLimits?.maxAudio);
  }
  if (media.type === 'video') {
    add('Edit video', 'edit', caps => !!caps.videoEditing && caps.referenceTagStyle === 'indexed' && !!caps.referenceLimits?.maxVideos);
    add('Extend video', 'extend', caps => !!caps.videoExtension && !!caps.extensionUsesFirstVideo);
  }
  return actions;
}

export function IndexedVideoHints({ limits, extending, selected }: Readonly<{
  limits: Limits;
  extending: boolean;
  selected: MediaDto[];
}>) {
  const hasImage = selected.some(item => item.type === 'image');
  return (
    <div className="reference-hints">
      {extending && <small>Continue from the end of the first video. Only the new footage is saved.</small>}
      {!!selected.length && <small>
        Select a tag to insert it into the prompt.
        {hasImage && !extending && ' To choose the opening frame, ask to start on @Image1.'}
      </small>}
      <details>
        <summary>Reference limits</summary>
        <small>
          Up to {limits.maxImages} images, {limits.maxVideos} {extending && 'other '}videos and {limits.maxAudio} audio clips.
          {limits.minVideoSeconds && ` Each video must be at least ${limits.minVideoSeconds} seconds, with ${limits.maxClipSeconds} seconds total.`}
          {limits.maxTotalBytes && ` All references combined can be up to ${formatBytes(limits.maxTotalBytes)}.`}
        </small>
      </details>
    </div>
  );
}

export function AudioReferenceOptions({ options, value, onChange, extending, original, hasAudio }: Readonly<{
  options: readonly AudioMode[];
  value: AudioChoice;
  onChange: (mode: AudioChoice) => void;
  extending: boolean;
  original: boolean;
  hasAudio: boolean;
}>) {
  return (
    <div className="reference-hints">
      <label>
        Audio reference
        <Form.Select value={value} onChange={event => onChange(event.target.value as AudioChoice)}>
          <option value="reference">{hasAudio ? modes.reference : 'Generate new audio'}</option>
          {original && <option value="original">{modes.original}</option>}
          {hasAudio && options.filter(mode => mode !== 'reference' && (mode !== 'soundtrack' || !extending)).map(mode =>
            <option key={mode} value={mode}>{modes[mode]}</option>)}
        </Form.Select>
      </label>
      <small>
        {value === 'reference' && (hasAudio ? 'Describe how to use @Audio1 in your prompt.' : 'For voice matching or a different soundtrack, add an audio clip.')}
        {value === 'original' && 'Keep the soundtrack from @Video1. The video must have an audio track.'}
        {value === 'voice' && 'Use a voice you have permission to match from @Audio1. Put the dialogue in quotes.'}
        {value === 'soundtrack' && 'Use @Audio1 as the soundtrack. Match the video duration to the recording.'}
        {extending && ' Soundtrack copying is unavailable for continuations.'}
      </small>
    </div>
  );
}
