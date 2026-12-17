import { useEffect, useId, useRef, useState } from 'react';
import { Alert, Button, Form, Modal, Spinner } from 'react-bootstrap';
import { ReferenceUploads, useReferenceUploads } from './ReferenceUploads';
import { useReferenceTags, videoTags } from './referenceTags';
import {
  AudioReferenceOptions, IndexedVideoHints, referenceIssue, supportsReference, type AudioChoice, type VideoStart,
} from './VideoReferenceOptions';
import type {
  GenerateVideoParams,
  MediaDto,
  VideoGenerationModelInfo,
  VideoReference,
} from '@gaia-framework/browser-sdk';
import { useServices } from '../../hooks/useServices';
import { useNotifications } from '../../hooks/useNotifications';
import { useTheme } from '../../hooks/useTheme';
import SavedMediaPicker from './SavedMediaPicker';
import { VideoReferenceList, type VideoReferenceChoice } from './VideoReferenceList';

type Choice = VideoReferenceChoice;
type Mode = VideoStart['mode'] | 'frames';

const keepAudio = "Keep @Video1's original audio unchanged.";
const promptLimit = 32_000;

function hasSoundtrackDirection(prompt: string) {
  const line = prompt.slice(prompt.lastIndexOf('\n') + 1).trim().replace(/\.$/, '');
  return /^copy the audio from @Audio1 (?:exactly without any changes|as is)$/i.test(line) ||
    /^(?:keep|preserve) the audio from @Audio1 unchanged$/i.test(line) ||
    /^(?:keep|preserve) @Audio1['’]s original audio unchanged$/i.test(line) ||
    /^use @Audio1 as the (?:unaltered|unchanged) soundtrack$/i.test(line);
}

function exceedsPromptLimit(prompt: string, mode: GenerateVideoParams['audioReferenceMode']) {
  // Muse adds directions after submission. Keep them out of the user's saved prompt.
  let available = promptLimit;
  if (mode === 'voice') available -= '\nThe speaker uses the voice from @Audio1.'.length;
  if (mode === 'soundtrack' && !hasSoundtrackDirection(prompt)) {
    available -= '\nCopy the audio from @Audio1 as is.'.length;
  }

  return prompt.length > available && [...prompt].length > available;
}

function nextRole(mode: Mode, items: Choice[]): VideoReference['role'] {
  if (mode !== 'frames') return 'reference';
  return items.some(({ role }) => role === 'firstFrame') ? 'lastFrame' : 'firstFrame';
}

function preferredModel(models: VideoGenerationModelInfo[], provider = models[0]?.provider) {
  const candidates = models.filter((model) => model.provider === provider);
  return candidates.find((model) => model.capabilities?.referenceImages) ?? candidates[0];
}

function startFrameOnly(caps: VideoGenerationModelInfo['capabilities']) {
  return caps?.startFrameOnly || (!!caps?.imageToVideo && !caps.firstLastFrames && !caps.referenceImages);
}

function defaultDuration(caps: VideoGenerationModelInfo['capabilities']) {
  return caps?.automaticDuration ? '-1' : String(caps?.durationSeconds?.textToVideo.default ?? 5);
}

function videoLimit(caps: VideoGenerationModelInfo['capabilities'], mode: Mode) {
  const extra = mode === 'extend' && caps?.extensionUsesFirstVideo ? 1 : 0;
  return (caps?.referenceLimits?.maxVideos ?? 0) + extra;
}

function selectionError(model: VideoGenerationModelInfo | undefined, mode: Mode, items: Choice[]) {
  const caps = model?.capabilities;
  const limits = caps?.referenceLimits;
  if (items.length && startFrameOnly(caps) && (mode === 'frames' || !caps?.referenceImages)) {
    if (mode !== 'frames' || items.length !== 1 || items[0].role !== 'firstFrame') {
      return 'Choose a single start frame for this model.';
    }
  }
  if (items.length && !caps?.imageToVideo && !caps?.referenceImages && !caps?.firstLastFrames)
    return 'Remove the saved media to use this text-only model.';
  if (caps && items.length > caps.maxReferences) return 'Too many references for this model.';
  if (!limits && items.some((i) => i.media.type !== 'image'))
    return 'This model accepts image references only.';
  if (mode === 'frames') {
    if (!items.length) return startFrameOnly(caps) ? 'Choose a start frame.' : 'Choose a start or end frame.';
    if (items.some((i) => i.media.type !== 'image' || i.role === 'reference'))
      return 'Assign each selected image a frame role, or remove it.';
    if (new Set(items.map((i) => i.role)).size !== items.length)
      return 'Choose only one image per frame role.';
    if (!limits?.standaloneLastFrame && !items.some((i) => i.role === 'firstFrame'))
      return 'This model requires a start frame.';
  } else {
    if (items.some((i) => i.role !== 'reference'))
      return 'Change each frame to a reference, or remove it.';
    const count = (type: string) => items.filter((i) => i.media.type === type).length;
    if (new Set(items.map((i) => i.media.id)).size !== items.length)
      return 'Remove the duplicate reference.';
    if (
      limits &&
      (count('image') > limits.maxImages ||
        count('video') > videoLimit(caps, mode) ||
        count('audio') > limits.maxAudio)
    )
      return 'The selected references exceed this model’s limit.';
    if ((mode === 'edit' || mode === 'extend') && !count('video')) return 'Choose a saved video.';
    if (mode === 'extend' && caps?.extensionVideoOnly && count('video') !== items.length)
      return 'HappyWan accepts only video references for extension.';
  }
  return caps && limits ? referenceIssue(items.map(item => item.media), caps, limits) : '';
}

export default function VideoComposer({
  onClose,
  initialReference,
  onGenerated,
  onUploaded,
  models,
}: Readonly<{
  models: VideoGenerationModelInfo[];
  initialReference?: VideoStart;
  onClose: () => void;
  onGenerated?: () => void;
  onUploaded?: () => void;
}>) {
  const { mediaService, libraryRenderService } = useServices();
  const { createNotification } = useNotifications();
  const { theme } = useTheme();
  const title = useId();
  const initialModel = initialReference?.model ?? preferredModel(models);
  const [modelId, setModelId] = useState(initialModel?.id ?? '');
  const [library, setLibrary] = useState<MediaDto[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [items, setItems] = useState<Choice[]>(() => initialReference
    ? [{ media: initialReference.media, role: 'reference', key: 0 }]
    : [],
  );
  const [mode, setMode] = useState<Mode>(initialReference?.mode ?? 'reference');
  const [prompt, setPrompt] = useState('');
  const [ratio, setRatio] = useState('adaptive');
  const [resolution, setResolution] = useState('480p');
  const [duration, setDuration] = useState(() => defaultDuration(initialModel?.capabilities));
  const durationChosen = useRef(false);
  const [audioMode, setAudioMode] = useState<AudioChoice>('reference');
  const [renderMode, setRenderMode] = useState<NonNullable<GenerateVideoParams['renderMode']>>('quality');
  const [audio, setAudio] = useState(true);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ media: MediaDto; extension: boolean }>();
  const active = useRef<AbortController | null>(null);
  const nextChoiceKey = useRef(1);
  const model = models.find((m) => m.id === modelId);
  const caps = model?.capabilities;
  const limits = caps?.referenceLimits;
  const providers = Array.from(new Set(models.map((m) => m.provider)));
  const singleFrame = startFrameOnly(caps);
  const onlyExtensionVideo = mode === 'extend' && !!caps?.extensionVideoOnly;
  const canReference = !!caps?.referenceImages || !!caps?.firstLastFrames ||
    (singleFrame && mode === 'frames') || onlyExtensionVideo;
  const remaining = Math.max(0, Math.min(
    (caps?.maxReferences ?? 0) - items.length,
    mode === 'frames' ? (singleFrame ? 1 : 2) - items.length : Number.POSITIVE_INFINITY,
  ));
  const imageSlots = onlyExtensionVideo ? 0 : Math.max(0, Math.min(remaining,
    mode !== 'frames' && limits ? limits.maxImages - items.filter(({ media }) => media.type === 'image').length : remaining,
  ));
  const selected = items.map(item => item.media);
  const videos = selected.filter(item => item.type === 'video');
  const recordings = selected.filter(item => item.type === 'audio');
  const previous = mode === 'extend' && !!caps?.extensionUsesFirstVideo;
  const indexed = caps?.referenceTagStyle === 'indexed';
  const tags = useReferenceTags(selected, indexed ? videoTags(selected, previous) : undefined, prompt, setPrompt, 'video');
  const videoSlots = Math.max(0, Math.min(remaining, videoLimit(caps, mode) - videos.length));
  const audioSlots = Math.max(0, Math.min(remaining, (limits?.maxAudio ?? 0) - recordings.length));
  const uploads = useReferenceUploads({
    selected, capabilities: caps, onUploaded,
    disabled: !canReference || onlyExtensionVideo || busy || !!result,
    slots: {
      image: imageSlots,
      video: caps?.uploadPartBytes && caps.maxVideoUploadBytes && limits?.maxVideos ? videoSlots : undefined,
      audio: caps?.uploadPartBytes && caps.maxAudioUploadBytes && limits?.maxAudio ? audioSlots : undefined,
    },
    onAdd(media) {
      setLibrary(current => [media, ...current.filter(({ id }) => id !== media.id)]);
      addLibraryItem(media);
    },
  });
  const { uploading } = uploads;
  const allowOriginalAudio = indexed && mode === 'edit' && !!videos.length && !!caps?.audioReferenceModes?.includes('soundtrack');
  const audioReferenceMode = audioMode !== 'original' && audioMode !== 'reference' && recordings.length &&
    caps?.audioReferenceModes?.includes(audioMode) ? audioMode : undefined;
  const applyOriginalAudio = allowOriginalAudio && audioMode === 'original' && !prompt.trimEnd().endsWith(keepAudio);
  const submittedPrompt = applyOriginalAudio ? prompt.trim() + '\n' + keepAudio : prompt.trim();
  const fixedResolution = indexed && caps?.resolutions.length === 1 ? caps.resolutions[0] : undefined;
  const imageRoles: VideoReference['role'][] = caps?.firstLastFrames && !singleFrame
    ? ['reference', 'firstFrame', 'lastFrame']
    : [mode === 'frames' && singleFrame ? 'firstFrame' : 'reference'];

  function chooseMode(value: Mode) {
    if (indexed) tags.reassign(videoTags(selected, value === 'extend' && !!caps?.extensionUsesFirstVideo));
    setMode(value);
    if ((value === 'extend' && audioMode === 'soundtrack') || (value !== 'edit' && audioMode === 'original')) {
      setAudioMode('reference');
    }
    uploads.clearError();
    setError('');
  }

  function chooseModel(nextId: string) {
    const next = models.find((m) => m.id === nextId)?.capabilities;
    tags.reassign(next?.referenceTagStyle === 'indexed'
      ? videoTags(selected, mode === 'extend' && !!next.extensionUsesFirstVideo) : undefined);
    setModelId(nextId);
    if (!durationChosen.current || next?.automaticDuration !== caps?.automaticDuration) {
      setDuration(defaultDuration(next));
      durationChosen.current = false;
    }
    uploads.clearError();
    setAudioMode('reference');
    if (
      (mode === 'edit' && !next?.videoEditing) ||
      (mode === 'extend' && !next?.videoExtension) ||
      (mode === 'frames' && !next?.firstLastFrames && !startFrameOnly(next))
    )
      setMode('reference');
    setResult(undefined);
    setError('');
  }
  const smartEdit = mode === 'edit' && caps?.editPreservesDuration;
  const adaptive =
    (mode === 'frames' && !!limits && !caps?.startFrameOnly) || smartEdit || (mode === 'extend' && caps?.extensionVideoOnly);
  const fixedFrameRatio = mode === 'frames' && (
    (singleFrame && !caps?.startFrameOnly) || ['minimax/', 'vidu/', 'ideogram/'].some(prefix => model?.id.startsWith(prefix))
  );
  const selectedRatio = adaptive ? 'adaptive' : caps?.aspectRatios.includes(ratio) ? ratio : '';
  const selectedResolution = caps?.resolutions.includes(resolution) ? resolution : '';
  const range = caps?.durationSeconds?.[mode === 'frames' || items.length ? 'imageToVideo' : 'textToVideo'];
  const durationOptions = range?.allowedValues ?? Array.from(
    { length: (range?.max ?? caps?.maxDuration ?? 2) - (range?.min ?? 2) + 1 },
    (_, index) => index + (range?.min ?? 2),
  );
  const automaticDuration = caps?.automaticDuration || !range;
  const durationUnavailable = !!caps?.durationControl && !smartEdit &&
    !(duration === '-1' && automaticDuration) && !durationOptions.includes(Number(duration));
  const invalid =
    selectionError(model, mode, items) || tags.error ||
    (indexed && exceedsPromptLimit(submittedPrompt, audioReferenceMode)
      ? 'Shorten the prompt to leave room for the audio instruction.' : '') ||
    (durationUnavailable ? 'Choose an available duration for this model.' : '');
  useEffect(() => {
    let mounted = true;
    mediaService
      .listMedia({ limit: 100 })
      .then((page) => {
        if (!mounted) return;
        setLibrary(previous => [...previous, ...page.items.filter(item => !previous.some(({ id }) => id === item.id))]);
        setCursor(page.nextCursor ?? null);
      })
      .catch((cause: unknown) => {
        if (!mounted) return;
        setError(
          cause instanceof Error && 'status' in cause && cause.status === 401
            ? 'Your session expired. Sign in again to load your saved media.'
            : 'Could not load your saved media.',
        );
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, [mediaService]);

  function addLibraryItem(media: MediaDto) {
    const key = nextChoiceKey.current++;
    uploads.clearError();
    setItems(previous => [...previous, { media, key, role: nextRole(mode, previous) }]);
  }

  async function generate() {
    if (!model || invalid || !prompt.trim() || active.current || uploading) return;
    const request = new AbortController();
    active.current = request;
    setBusy(true);
    setError('');
    setResult(undefined);
    try {
      const response = await libraryRenderService.generate(
        {
          model: modelId,
          prompt: submittedPrompt,
          ...((mode === 'edit' || mode === 'extend') && { operation: mode }),
          ...(caps?.durationControl && { duration: smartEdit ? -1 : Number(duration) }),
          ...(caps?.outputAudio && !caps.audioAlwaysOn && { audio }),
          ...(audioReferenceMode && { audioReferenceMode }),
          ...(caps?.renderModes?.includes(renderMode) && { renderMode }),
          ...(!fixedFrameRatio &&
            selectedRatio && { aspectRatio: selectedRatio as GenerateVideoParams['aspectRatio'] }),
          ...(selectedResolution && {
            resolution: selectedResolution as GenerateVideoParams['resolution'],
          }),
          ...(items.length > 0 && {
            references: items.map(({ media, role }) => ({ mediaId: media.id, role })),
          }),
        },
        request,
        createNotification,
      );
      const saved = response.media[0];
      if (!saved) {
        setError(
          'The server returned no saved video. Check your Media Library before generating again.',
        );
        return;
      }
      setResult({ media: saved, extension: previous || onlyExtensionVideo });
      onGenerated?.();
      setLibrary((old) => [...response.media, ...old]);
    } catch (e) {
      if (request.signal.aborted)
        setError('Stopped waiting. A submitted generation may still finish at the provider.');
      else if (
        e instanceof Error &&
        'code' in e &&
        e.code === 'video_provider_rejected' &&
        'status' in e &&
        e.status === 401
      )
        setError(
          'The video provider rejected its configured credential. Choose another provider or contact your administrator.',
        );
      else if (e instanceof Error && 'status' in e && e.status === 401)
        setError('Your session expired. Sign in again to create a video.');
      else if (e instanceof Error && 'uncertain' in e && e.uncertain === true)
        setError(`${e.message} Check your Media Library before submitting another request.`);
      else setError(e instanceof Error ? e.message : 'Video generation failed.');
    } finally {
      active.current = null;
      setBusy(false);
    }
  }
  return (
    <Modal
      centered
      scrollable
      show
      dialogClassName="library-dialog library-composer-dialog"
      data-bs-theme={theme}
      aria-labelledby={title}
      onHide={onClose}
    >
      <Modal.Header closeButton>
        <Modal.Title id={title}>Create video</Modal.Title>
      </Modal.Header>
      <Modal.Body onPaste={uploads.paste}>
        {loading && <Spinner size="sm" role="status" aria-label="Loading saved media" />}
        {!loading && !model && !error && <p>No video models are available.</p>}
        {error && (
          <Alert variant="danger" role="alert">
            {error}
          </Alert>
        )}
        {busy && <p className="video-status" role="status"><Spinner size="sm" className="me-2" />Generating your video. You can close this dialog. Check the Media Library or notifications for the result.</p>}
        {result && <p role="status">Video saved to your Media Library.</p>}
        {model && (
          <fieldset hidden={!!result} disabled={busy || uploading} className="video-composer-fields">
            <div className="video-model-pickers">
              <label>
                Provider
                <Form.Select
                  value={model.provider}
                  onChange={(e) => {
                    const next = preferredModel(models, e.target.value);
                    if (next) chooseModel(next.id);
                  }}
                >
                  {providers.map((provider) => (
                    <option key={provider}>{provider}</option>
                  ))}
                </Form.Select>
              </label>
              <label>
                Video model
                <Form.Select value={modelId} onChange={(e) => chooseModel(e.target.value)}>
                  {models
                    .filter((m) => m.provider === model.provider)
                    .map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.displayName}
                      </option>
                    ))}
                </Form.Select>
              </label>
            </div>
            {(caps && (singleFrame || caps.firstLastFrames || caps.videoEditing || caps.videoExtension)) && (
              <label>
                Task
                <Form.Select value={mode} onChange={(e) => chooseMode(e.target.value as Mode)}>
                  <option value="reference">{singleFrame && !caps.referenceImages ? 'Generate from text' : 'Generate from text or references'}</option>
                  {singleFrame && <option value="frames">Animate a start frame</option>}
                  {caps.firstLastFrames && <option value="frames">Start/end frames</option>}
                  {caps.videoEditing && <option value="edit">Edit video</option>}
                  {caps.videoExtension && <option value="extend">Extend video</option>}
                </Form.Select>
              </label>
            )}
            <label>
              Prompt
              <Form.Control
                as="textarea"
                ref={tags.field}
                value={prompt}
                maxLength={
                  limits && !limits.clipLimitPerReference && !indexed
                    ? limits.standaloneLastFrame
                      ? 25000
                      : 20000
                    : model.id.startsWith('minimax/')
                      ? 7000
                      : promptLimit
                }
                placeholder="Describe the scene, motion and camera movement…"
                rows={3}
                onChange={(e) => setPrompt(e.target.value)}
              />
            </label>
            <div className="video-references">
              {canReference && !onlyExtensionVideo && <ReferenceUploads uploads={uploads} />}
              <VideoReferenceList
                items={items}
                tags={tags.tags}
                onInsert={tags.insert}
                imageRoles={imageRoles}
                onChangeRole={(key, role) => setItems(old => old.map(item => item.key === key ? { ...item, role } : item))}
                onRemove={key => {
                  const next = items.filter(item => item.key !== key);
                  const media = next.map(item => item.media);
                  tags.reassign(indexed ? videoTags(media, previous) : undefined, media);
                  setItems(next);
                  const source = audioMode === 'original' ? videos[0] : recordings[0];
                  if (items.find(item => item.key === key)?.media.id === source?.id) {
                    setAudioMode('reference');
                  }
                  uploads.clearError();
                }}
              />
              {canReference && (
                <SavedMediaPicker
                  label="Saved media"
                  options={library.filter(media => {
                    if (onlyExtensionVideo) return media.type === 'video';
                    if (caps && !supportsReference(media, caps)) return false;
                    if (media.type === 'image') return true;
                    if (!limits || mode === 'frames') return false;
                    return (media.type === 'video' && limits.maxVideos > 0)
                      || (media.type === 'audio' && limits.maxAudio > 0);
                  })}
                  loading={loading}
                  disabled={!remaining || busy || uploading}
                  unavailable={media => {
                    if (media.type === 'image' && !imageSlots) return true;
                    if (media.type === 'video' && !videoSlots) return true;
                    if (media.type === 'audio' && !audioSlots) return true;
                    const selected = items.filter(item => item.media.id === media.id).length;
                    return selected >= (mode === 'frames' ? 2 : 1);
                  }}
                  onSelect={media => { if (media) addLibraryItem(media); }}
                />
              )}
              {canReference && cursor && (
                <Button
                  variant="outline-secondary"
                  onClick={async () => {
                    try {
                      const page = await mediaService.listMedia({ cursor, limit: 100 });
                      setLibrary((old) => [
                        ...old,
                        ...page.items.filter((i) => !old.some((existing) => existing.id === i.id)),
                      ]);
                      setCursor(page.nextCursor ?? null);
                    } catch {
                      setError('Could not load more saved media.');
                    }
                  }}
                >
                  Load more media
                </Button>
              )}
              {canReference && mode === 'frames' && (
                <small>
                  {singleFrame ? 'Add one image to animate.' : 'Add one image per frame.'}{' '}
                  {!singleFrame && (limits?.standaloneLastFrame
                    ? 'Either frame can be used alone.'
                    : 'An end frame requires a start frame.')}
                </small>
              )}
              {canReference && !limits && mode === 'reference' && (
                <small>Up to {caps?.maxReferences} images.</small>
              )}
              {(!!recordings.length || allowOriginalAudio) && !!caps?.audioReferenceModes?.length && (
                <AudioReferenceOptions options={caps.audioReferenceModes} value={audioMode}
                  onChange={setAudioMode} extending={mode === 'extend'} original={allowOriginalAudio}
                  hasAudio={!!recordings.length} />
              )}
              {limits && indexed && <IndexedVideoHints limits={limits} extending={previous} selected={selected} />}
              {limits && !indexed && mode !== 'frames' && !onlyExtensionVideo && (
                <small>
                  {limits.clipLimitPerReference
                    ? `Up to ${caps?.maxReferences} images, videos, or audio clips in total. Only the first ${limits.maxClipSeconds} seconds of each clip are used.`
                    : `Up to ${limits.maxImages} images, ${limits.maxVideos} videos and ${limits.maxAudio} audio clips. Video and audio each allow ${limits.maxClipSeconds} seconds combined.`}
                </small>
              )}
              {invalid && <div className="video-validation" role="status">{invalid}</div>}
            </div>
            <div className="video-output-settings">
              {!!caps?.renderModes?.length && (
                <label>
                  Render mode
                  <Form.Select value={renderMode} onChange={(e) => setRenderMode(e.target.value as NonNullable<GenerateVideoParams['renderMode']>)}>
                    {caps.renderModes.map((value) => (
                      <option key={value} value={value}>{value === 'fast' ? 'Fast' : 'Quality'}</option>
                    ))}
                  </Form.Select>
                </label>
              )}
              {!!caps?.resolutions.length && !fixedResolution && (
                <label>
                  Resolution
                  <Form.Select
                    value={selectedResolution}
                    onChange={(e) => setResolution(e.target.value)}
                  >
                    <option value="">Model default</option>
                    {caps?.resolutions.map((r) => (
                      <option key={r}>{r}</option>
                    ))}
                  </Form.Select>
                </label>
              )}
              {!!caps?.aspectRatios.length && !fixedFrameRatio && (
                <label>
                  Aspect ratio
                  <Form.Select
                    disabled={adaptive}
                    value={selectedRatio}
                    onChange={(e) => setRatio(e.target.value)}
                  >
                    <option value="">Model default</option>
                    {caps?.aspectRatios.map((r) => (
                      <option key={r}>{r}</option>
                    ))}
                  </Form.Select>
                </label>
              )}
              {caps?.durationControl && (
                <label>
                  Duration
                  <Form.Select
                    disabled={!!smartEdit}
                    value={smartEdit ? '-1' : duration}
                    onChange={(e) => {
                      durationChosen.current = true;
                      setDuration(e.target.value);
                    }}
                  >
                    {durationUnavailable && (
                      <option value={duration} disabled>
                        {duration} seconds (unavailable)
                      </option>
                    )}
                    {automaticDuration && <option value="-1">Automatic</option>}
                    {durationOptions.map((seconds) => (
                      <option key={seconds} value={seconds}>
                        {seconds} seconds
                      </option>
                    ))}
                  </Form.Select>
                </label>
              )}
            </div>
            {caps?.audioAlwaysOn && <small className="music-notice">
              {fixedResolution ? `Output is ${fixedResolution} with audio.` : 'Audio is included in every video.'}
              {indexed && mode === 'edit' && ' Choose the output duration and aspect ratio above. They can differ from the original clip.'}
            </small>}
            {caps?.outputAudio && !caps.audioAlwaysOn && (
              <Form.Check
                id={title + '-soundtrack'}
                label="Generate soundtrack"
                checked={audio}
                onChange={(e) => setAudio(e.target.checked)}
              />
            )}
            {caps?.extensionVideoOnly && mode === 'extend' && (
              <small>
                Use up to {limits?.maxVideos} saved videos. Extending before or after the source
                returns only the new segment. Describe the direction in your prompt.
              </small>
            )}
          </fieldset>
        )}
        {result && (
          <figure className="mt-3 mb-0">
            <video
              className="video-composer-preview"
              aria-label={result.extension ? 'Video extension' : 'Generated video'}
              playsInline
              controls
              src={result.media.signedUrl}
            />
            {result.extension && (
              <figcaption>
                For a one-direction extension, this download contains only the new segment.
              </figcaption>
            )}
          </figure>
        )}
      </Modal.Body>
      <Modal.Footer>
        {busy ? (
          <Button variant="secondary" onClick={() => active.current?.abort()}>
            Stop waiting
          </Button>
        ) : result ? (
          <Button variant="secondary" onClick={() => setResult(undefined)}>Create another</Button>
        ) : (
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
        )}
        {result ? (
          <Button onClick={onClose}>Done</Button>
        ) : busy ? (
          <Button onClick={onClose}>Continue in background</Button>
        ) : <Button
          disabled={!model || !prompt.trim() || uploading || !!invalid}
          onClick={() => void generate()}
        >
          Generate video
        </Button>}
      </Modal.Footer>
    </Modal>
  );
}
