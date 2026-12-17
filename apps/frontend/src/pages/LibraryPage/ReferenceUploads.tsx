import { useEffect, useRef, useState, type ClipboardEvent } from 'react';
import { Alert, Button } from 'react-bootstrap';
import FileUploadOutlined from '@mui/icons-material/FileUploadOutlined';
import type { MediaDto, VideoGenerationModelInfo } from '@gaia-framework/browser-sdk';
import { useServices } from '../../hooks/useServices';
import { acceptsWebmTracks, attachmentMime, audioFormats } from '../../utils/chatAttachments';
import { formatBytes, imageUploadError, IMAGE_UPLOAD_TYPES, mediaTitle } from './mediaPresentation';

type Kind = 'image' | 'video' | 'audio';
type Options = {
  selected: MediaDto[];
  slots: { image: number; video?: number; audio?: number };
  capabilities?: VideoGenerationModelInfo['capabilities'];
  disabled: boolean;
  onAdd: (item: MediaDto) => void;
  onUploaded?: (item: MediaDto) => void;
};

const fileKinds = {
  image: { label: 'images', accept: IMAGE_UPLOAD_TYPES.join(',') },
  video: { label: 'video', accept: 'video/mp4,.mp4' },
  audio: { label: 'audio', accept: '' },
};

const standardAudio = ['audio/mpeg', 'audio/wav'];

async function recordingFormat(kind: Kind, file: File, supported: string[]) {
  const mime = attachmentMime(file);
  if (kind === 'video') {
    if (mime === 'video/mp4') return mime;
    throw new Error('Choose an MP4 video.');
  }
  if (!mime || !supported.includes(mime) || !await acceptsWebmTracks(file, mime)) {
    throw new Error('Choose an audio file in one of the supported formats.');
  }
  return mime;
}

function bytesUsed(items: MediaDto[]) {
  return items.reduce((sum, item) => sum + (item.fileSize ?? 0), 0);
}

function uploadIssue(kind: Kind, files: File[], { slots, selected, capabilities }: Options) {
  const available = slots[kind] ?? 0;
  if (!available) return 'Remove a reference before adding another ' + kind + '.';
  if (files.length > available) return `You can add ${available} more ${kind} ${available === 1 ? 'file' : 'files'}.`;

  const limits = capabilities?.referenceLimits;
  const size = files.reduce((sum, file) => sum + file.size, 0);
  if (limits?.maxTotalBytes && bytesUsed(selected) + size > limits.maxTotalBytes) {
    return `Keep all references under ${formatBytes(limits.maxTotalBytes)} in total.`;
  }
  if (kind === 'audio' && limits?.maxAudioBytes && bytesUsed(selected.filter(item => item.type === 'audio')) + size > limits.maxAudioBytes) {
    return `Keep audio references under ${formatBytes(limits.maxAudioBytes)} in total.`;
  }
}

export function useReferenceUploads(options: Options) {
  const { mediaService } = useServices();
  const [error, setError] = useState('');
  const [progress, setProgress] = useState('');
  const active = useRef<AbortController | null>(null);
  const { capabilities, disabled, selected, onAdd, onUploaded } = options;
  const supportedAudio = (capabilities?.referenceLimits?.audioMimeTypes ?? standardAudio).filter(type => audioFormats.has(type));

  useEffect(() => () => active.current?.abort(), []);

  async function save(kind: Kind, file: File, signal: AbortSignal) {
    if (kind === 'image') {
      const issue = imageUploadError(file);
      if (issue) throw new Error(issue);
      return mediaService.uploadImage(file, signal);
    }

    const mime = await recordingFormat(kind, file, supportedAudio);
    const limit = kind === 'video' ? capabilities?.maxVideoUploadBytes : capabilities?.maxAudioUploadBytes;
    if (!capabilities?.uploadPartBytes || !limit) throw new Error('This upload is unavailable.');
    if (!file.size || file.size > limit) throw new Error(`Choose a non-empty ${kind} file up to ${formatBytes(limit)}.`);
    return mediaService.uploadRecording(file, mime, capabilities.uploadPartBytes, signal,
      (sent, total) => setProgress(`Uploading ${kind} · ${Math.round(100 * sent / total)}%`));
  }

  async function upload(kind: Kind, files: File[]) {
    if (disabled || active.current || !files.length) return;
    const issue = uploadIssue(kind, files, options);
    if (issue) return setError(issue);

    const controller = new AbortController();
    active.current = controller;
    setError('');
    const failures = new Set<string>();
    const ids = new Set(selected.map(item => item.id));
    try {
      for (const file of files) {
        setProgress(`Saving ${kind}…`);
        try {
          const item = await save(kind, file, controller.signal);
          if (controller.signal.aborted) return;
          onUploaded?.(item);
          if (ids.has(item.id)) {
            failures.add(`${mediaTitle(item, 56)} is already selected.`);
            continue;
          }
          ids.add(item.id);
          onAdd(item);
        } catch (cause) {
          if (controller.signal.aborted) return;
          failures.add(cause instanceof Error ? cause.message : 'Could not upload the reference.');
        }
      }
    } finally {
      active.current = null;
      if (!controller.signal.aborted) {
        setProgress('');
        setError([...failures].join(' '));
      }
    }
  }

  function paste(event: ClipboardEvent<HTMLElement>) {
    if (disabled) return;
    const images = Array.from(event.clipboardData.files).filter(file => file.type.startsWith('image/'));
    if (!images.length) return;
    event.preventDefault();
    void upload('image', images);
  }

  return {
    error, progress, uploading: !!progress, upload, paste, clearError: () => setError(''),
    slots: options.slots, supportedAudio,
  };
}

function UploadButton({ kind, slots, upload, supportedAudio }: Readonly<{
  kind: Kind;
  supportedAudio: string[];
  slots: number;
  upload: ReturnType<typeof useReferenceUploads>['upload'];
}>) {
  const input = useRef<HTMLInputElement>(null);
  const { label } = fileKinds[kind];
  const accept = kind === 'audio' ? supportedAudio.flatMap(mime => [mime, '.' + audioFormats.get(mime)]).join(',')
    : fileKinds[kind].accept;
  return (
    <>
      <Button type="button" variant="outline-secondary" size="sm" disabled={!slots}
        aria-label={`Upload ${label}`} onClick={() => input.current?.click()}>
        <FileUploadOutlined fontSize="small" aria-hidden="true" />
        <span><span className="reference-upload-verb">Upload </span>{label}</span>
      </Button>
      <input type="file" ref={input} hidden multiple={slots > 1} disabled={!slots}
        aria-label={`Upload reference ${label}`} accept={accept}
        onChange={event => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = '';
          void upload(kind, files);
        }} />
    </>
  );
}

export function ReferenceUploads({ uploads }: Readonly<{ uploads: ReturnType<typeof useReferenceUploads> }>) {
  const { error, progress, slots, upload, supportedAudio } = uploads;
  return (
    <>
      <div className="video-reference-upload">
        {(['image', 'video', 'audio'] as const).map(kind => slots[kind] !== undefined && (
          <UploadButton key={kind} kind={kind} slots={slots[kind]} upload={upload} supportedAudio={supportedAudio} />
        ))}
        {slots.image > 0 && <small>Or paste an image. Uploads save to your library.</small>}
      </div>
      {progress && <small role="status">{progress}</small>}
      {error && <Alert className="mb-0" variant="warning" role="alert">{error}</Alert>}
    </>
  );
}
