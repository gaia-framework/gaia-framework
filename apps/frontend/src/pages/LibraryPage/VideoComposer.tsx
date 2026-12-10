import { useEffect, useId, useRef, useState } from 'react';
import { Alert, Button, Form, Modal, Spinner } from 'react-bootstrap';
import type {
  GenerateVideoParams,
  MediaDto,
  VideoGenerationModelInfo,
  VideoReference,
} from '@gaia-framework/browser-sdk';
import { useServices } from '../../hooks/useServices';
import { useTheme } from '../../hooks/useTheme';

type Choice = { media: MediaDto; role: VideoReference['role'] };
type Mode = 'reference' | 'frames' | 'edit' | 'extend';

function preferredModel(models: VideoGenerationModelInfo[], provider = models[0]?.provider) {
  const candidates = models.filter((model) => model.provider === provider);
  return candidates.find((model) => model.capabilities?.referenceImages) ?? candidates[0];
}

function startFrameOnly(caps: VideoGenerationModelInfo['capabilities']) {
  return caps?.startFrameOnly || (!!caps?.imageToVideo && !caps.firstLastFrames && !caps.referenceImages);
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
        count('video') > limits.maxVideos ||
        count('audio') > limits.maxAudio)
    )
      return 'The selected references exceed this model’s limit.';
    if ((mode === 'edit' || mode === 'extend') && !count('video')) return 'Choose a saved video.';
    if (mode === 'extend' && caps?.extensionVideoOnly && count('video') !== items.length)
      return 'HappyWan accepts only video references for extension.';
  }
  return '';
}

export default function VideoComposer({
  onClose,
  onGenerated,
  models,
}: Readonly<{ models: VideoGenerationModelInfo[]; onClose: () => void; onGenerated: () => void }>) {
  const { mediaService } = useServices();
  const { theme } = useTheme();
  const title = useId();
  const [modelId, setModelId] = useState(() => preferredModel(models)?.id ?? '');
  const [library, setLibrary] = useState<MediaDto[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [items, setItems] = useState<Choice[]>([]);
  const [mode, setMode] = useState<Mode>('reference');
  const [prompt, setPrompt] = useState('');
  const [ratio, setRatio] = useState('adaptive');
  const [resolution, setResolution] = useState('480p');
  const [duration, setDuration] = useState(() => preferredModel(models)?.capabilities?.automaticDuration ? '-1' : '5');
  const [renderMode, setRenderMode] = useState<NonNullable<GenerateVideoParams['renderMode']>>('quality');
  const [audio, setAudio] = useState(true);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ media: MediaDto; extension: boolean }>();
  const active = useRef<AbortController | null>(null);
  const model = models.find((m) => m.id === modelId);
  const caps = model?.capabilities;
  const limits = caps?.referenceLimits;
  const providers = Array.from(new Set(models.map((m) => m.provider)));
  const singleFrame = startFrameOnly(caps);
  const canReference = !!caps?.referenceImages || !!caps?.firstLastFrames || (singleFrame && mode === 'frames');
  function chooseModel(nextId: string) {
    const next = models.find((m) => m.id === nextId)?.capabilities;
    setModelId(nextId);
    if (next?.automaticDuration !== caps?.automaticDuration) setDuration(next?.automaticDuration ? '-1' : '5');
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
    selectionError(model, mode, items) ||
    (durationUnavailable ? 'Choose an available duration for this model.' : '');
  useEffect(() => {
    let mounted = true;
    mediaService
      .listMedia({ limit: 100 })
      .then((page) => {
        if (!mounted) return;
        setLibrary(page.items);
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
      active.current?.abort();
    };
  }, [mediaService]);

  async function generate() {
    if (!model || invalid || active.current) return;
    const request = new AbortController();
    active.current = request;
    setBusy(true);
    setError('');
    setResult(undefined);
    try {
      const response = await mediaService.generateVideo(
        {
          model: modelId,
          prompt: prompt.trim(),
          ...((mode === 'edit' || mode === 'extend') && { operation: mode }),
          ...(caps?.durationControl && { duration: smartEdit ? -1 : Number(duration) }),
          ...(caps?.outputAudio && { audio }),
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
        request.signal,
      );
      const saved = response.media[0];
      if (!saved) {
        setError(
          'The server returned no saved video. Check your Media Library before generating again.',
        );
        return;
      }
      setResult({ media: saved, extension: mode === 'extend' && !!caps?.extensionVideoOnly });
      onGenerated();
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
      size="lg"
      data-bs-theme={theme}
      aria-labelledby={title}
      onHide={() => {
        if (!busy) onClose();
      }}
    >
      <Modal.Header closeButton={!busy}>
        <Modal.Title id={title}>Create video</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        {loading && <Spinner size="sm" role="status" aria-label="Loading saved media" />}
        {!loading && !model && !error && <p>No video models are available.</p>}
        {error && (
          <Alert variant="danger" role="alert">
            {error}
          </Alert>
        )}
        {busy && <p role="status">Longer clips can take several minutes. Keep this dialog open.</p>}
        {model && (
          <fieldset disabled={busy} className="video-composer-fields">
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
                <Form.Select value={mode} onChange={(e) => setMode(e.target.value as Mode)}>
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
                value={prompt}
                maxLength={
                  limits && !limits.clipLimitPerReference
                    ? limits.standaloneLastFrame
                      ? 25000
                      : 20000
                    : model.id.startsWith('minimax/')
                      ? 7000
                      : 32000
                }
                rows={3}
                onChange={(e) => setPrompt(e.target.value)}
              />
            </label>
            {canReference && (
              <label>
                Saved media
                <Form.Select
                  value=""
                  disabled={singleFrame && mode === 'frames' && items.length > 0}
                  onChange={(e) => {
                    const media = library.find((i) => i.id === e.target.value);
                    if (media)
                      setItems((previous) => [
                        ...previous,
                        {
                          media,
                          role:
                            mode === 'frames'
                              ? previous.some((i) => i.role === 'firstFrame')
                                ? 'lastFrame'
                                : 'firstFrame'
                              : 'reference',
                        },
                      ]);
                  }}
                >
                  <option value="">Choose from library…</option>
                  {library
                    .filter(
                      (i) =>
                        (i.type === 'image' || (!!limits && ['audio', 'video'].includes(i.type))) &&
                        (mode !== 'frames' || i.type === 'image'),
                    )
                    .map((i) => (
                      <option
                        key={i.id}
                        value={i.id}
                        disabled={items.some(
                          (item) =>
                            item.media.id === i.id &&
                            (mode !== 'frames' ||
                              items.filter((entry) => entry.media.id === i.id).length >= 2),
                        )}
                      >
                        {i.fileName} ({i.type})
                      </option>
                    ))}
                </Form.Select>
              </label>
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
            {items.map((item, index) => (
              <div key={index} className="video-reference-row">
                <span className="video-reference-name">
                  {index + 1}. {item.media.fileName}
                </span>
                <Form.Select
                  className="w-auto"
                  aria-label={'Role for ' + item.media.fileName}
                  value={item.role}
                  onChange={(e) =>
                    setItems((old) =>
                      old.map((i, n) =>
                        n === index ? { ...i, role: e.target.value as VideoReference['role'] } : i,
                      ),
                    )
                  }
                >
                  {singleFrame && mode === 'frames' && <option value="firstFrame">Start frame</option>}
                  {(!singleFrame || mode !== 'frames' || item.role === 'reference') && <option value="reference">Reference</option>}
                  {caps?.firstLastFrames && item.media.type === 'image' && (
                    <>
                      <option value="firstFrame">Start frame</option>
                      <option value="lastFrame">End frame</option>
                    </>
                  )}
                </Form.Select>
                <Button
                  size="sm"
                  variant="outline-secondary"
                  onClick={() => setItems((old) => old.filter((_, n) => n !== index))}
                >
                  Remove
                </Button>
              </div>
            ))}
            {canReference && mode === 'frames' && (
              <small>
                {singleFrame ? 'Select one saved image to animate.' : 'Select one image per frame.'}{' '}
                {!singleFrame && (limits?.standaloneLastFrame
                  ? 'Either frame can be used alone.'
                  : 'An end frame requires a start frame.')}
              </small>
            )}
            {canReference && !limits && mode === 'reference' && (
              <small>Up to {caps?.maxReferences} saved images.</small>
            )}
            {limits && mode !== 'frames' && !(mode === 'extend' && caps?.extensionVideoOnly) && (
              <small>
                {limits.clipLimitPerReference
                  ? `Up to ${caps?.maxReferences} images, videos, or audio clips in total. Only the first ${limits.maxClipSeconds} seconds of each clip are used.`
                  : `Up to ${limits.maxImages} images, ${limits.maxVideos} videos and ${limits.maxAudio} audio clips. Video and audio each allow ${limits.maxClipSeconds} seconds combined.`}
              </small>
            )}
            {invalid && <div role="status">{invalid}</div>}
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
              {!!caps?.resolutions.length && (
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
                    onChange={(e) => setDuration(e.target.value)}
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
            {caps?.outputAudio && (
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
        ) : (
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
        )}
        <Button
          disabled={!model || !prompt.trim() || busy || !!invalid}
          onClick={() => void generate()}
        >
          {busy ? 'Generating…' : 'Generate video'}
        </Button>
      </Modal.Footer>
    </Modal>
  );
}
