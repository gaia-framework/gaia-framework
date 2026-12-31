import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { layerChoices } from '../../Media/LayerEditor/layerModels';
import type { MediaDto, ImageGenerationModelInfo } from '@gaia-framework/browser-sdk';
import LayerEditor from '../../Media/LayerEditor/LayerEditor';
import LayersOutlined from '@mui/icons-material/LayersOutlined';
import DownloadIcon from '@mui/icons-material/Download';
import InfoOutlined from '@mui/icons-material/InfoOutlined';
import UseImageForEditButton from '../Messages/UseImageForEditButton';

import { useServices } from '../../../hooks/useServices';
import { readOriginalImage, saveOriginalImage } from '../../../utils/downloadOriginalImage';
import { createMediaDownloadUrl } from '../../../utils/mediaDownload';

import { collectToolResultMedia, type ToolResultMediaItem } from '../../../utils/toolResultMedia';

export function preparedLayerId(result: unknown) {
  if (!result || typeof result !== 'object') return undefined;
  const output = 'value' in result ? result.value : result;
  if (!output || typeof output !== 'object' || !('layerDocumentId' in output)) return undefined;
  const id = output.layerDocumentId;
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id) ? id : undefined;
}

const isExpiringSoon = (expiresAt?: string) => {
  if (!expiresAt) return false;
  const expiration = Date.parse(expiresAt);
  return Number.isFinite(expiration) && expiration <= Date.now() + 30_000;
};

const formatFileSize = (size?: number) => {
  if (!Number.isFinite(size)) return undefined;
  if ((size as number) < 1024) return `${size} B`;
  if ((size as number) < 1024 * 1024) return `${((size as number) / 1024).toFixed(1)} KB`;
  return `${((size as number) / (1024 * 1024)).toFixed(1)} MB`;
};

/** Keep a mounted preview on its current bytes when a later event refreshes delivery metadata. */
function ToolImagePreview({ url, label, recover }: Readonly<{ url: string; label: string; recover: () => Promise<string | null> }>) {
  const [previewUrl, setPreviewUrl] = useState(url);
  const recoveryAttempted = useRef(false);
  const onError = () => {
    if (recoveryAttempted.current) return;
    recoveryAttempted.current = true;
    void recover().then(replacement => { if (replacement) setPreviewUrl(replacement); });
  };
  return <img src={previewUrl} alt={label} onError={onError} onLoad={() => { recoveryAttempted.current = false; }} />;
}

export type ImageResultKind = 'generated' | 'edited' | 'layered';

function getResultTitle(count: number, imageResult?: ImageResultKind, videoResult = false) {
  if (imageResult === 'layered') return 'Editable layers';
  if (imageResult) {
    return `${imageResult === 'generated' ? 'Generated' : 'Edited'} ${count === 1 ? 'image' : 'images'}`;
  }

  if (videoResult) {
    return `Generated ${count === 1 ? 'video' : 'videos'}`;
  }

  return 'Outputs';
}

/** Keep playback position and buffered bytes when only delivery metadata changes. */
function ToolPlayer({
  url,
  recover,
  audioLabel,
}: Readonly<{ url: string; recover: () => Promise<string | null>; audioLabel?: string }>) {
  const [previewUrl, setPreviewUrl] = useState(url);
  const recovered = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const onError = () => {
    if (recovered.current) {
      return;
    }
    recovered.current = true;
    void recover().then(replacement => {
      if (replacement && mounted.current) {
        setPreviewUrl(replacement);
      }
    });
  };

  if (audioLabel) {
    return <audio controls aria-label={audioLabel} preload="metadata" src={previewUrl} onError={onError} />;
  }

  return (
    <video // NOSONAR -- tool media has no caption-track contract yet.
      controls
      aria-label="Generated video"
      preload="metadata"
      src={previewUrl}
      onError={onError}
    />
  );
}

const ToolResultMedia: React.FC<{
  value: unknown;
  imageResult?: ImageResultKind;
  musicResult?: boolean;
  videoResult?: boolean;
}> = ({ value, imageResult, videoResult, musicResult }) => {
  const { mediaService } = useServices();
  const items = Array.from(new Map(
    collectToolResultMedia(value)
      .filter(item => !videoResult || item.type === 'video')
      .filter(item => !musicResult || item.type === 'audio')
      .map(item => [item.mediaId, item]),
  ).values());
  const [layerSource, setLayerSource] = useState<MediaDto>();
  const [layerModels, setLayerModels] = useState<ImageGenerationModelInfo[]>([]);
  const layerDocumentId = imageResult === 'layered' && items.length === 1 && items[0].type === 'image'
    ? preparedLayerId(value)
    : undefined;
  const hasLayerCandidate = (imageResult === 'generated' || imageResult === 'edited')
    && items.some(item => item.type === 'image');

  useEffect(() => {
    if (!hasLayerCandidate) return;
    let active = true;
    void mediaService.listImageModels().then(({models}) => {
      if (active) setLayerModels(models);
    }).catch(() => {});
    return () => { active = false; };
  }, [hasLayerCandidate, mediaService]);

  const [refreshedUrls, setRefreshedUrls] = useState<Record<string, string>>({});
  const refreshes = useRef(new Map<string, Promise<string | null>>());
  const downloads = useRef(new Map<string, AbortController>());
  const [editorError, setEditorError] = useState('');
  const [opening, setOpening] = useState<string>();

  async function openLayers(mediaId: string) {
    if (opening) return;
    setOpening(mediaId);
    try {
      setEditorError('');
      setLayerSource(await mediaService.getMedia(mediaId));
    } catch {
      setEditorError('Could not open this library image.');
    } finally {
      setOpening(undefined);
    }
  }

  const [downloading, setDownloading] = useState<Record<string, boolean>>({});
  const [downloadErrors, setDownloadErrors] = useState<Record<string, boolean>>({});
  useEffect(() => {
    const active = downloads.current;
    return () => { active.forEach(controller => controller.abort()); active.clear(); };
  }, []);

  if (items.length === 0) return null;

  const refresh = (mediaId: string) => {
    const existing = refreshes.current.get(mediaId);
    if (existing) return existing;
    const request = mediaService.getMedia(mediaId)
      .then(media => {
        setRefreshedUrls(current => ({ ...current, [mediaId]: media.signedUrl }));
        return media.signedUrl;
      })
      .catch(() => null)
      .finally(() => refreshes.current.delete(mediaId));
    refreshes.current.set(mediaId, request);
    return request;
  };

  const download = (event: React.MouseEvent<HTMLAnchorElement>, item: ToolResultMediaItem) => {
    if (item.type === 'image' && ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(item.mimeType ?? '')) {
      event.preventDefault();
      if (downloads.current.has(item.mediaId)) return;
      const controller = new AbortController();
      downloads.current.set(item.mediaId, controller);
      setDownloading(current => ({ ...current, [item.mediaId]: true }));
      setDownloadErrors(current => ({ ...current, [item.mediaId]: false }));
      const timeout = window.setTimeout(() => controller.abort(), 30_000);
      void (async () => {
        const response = await mediaService.downloadImage(item.mediaId, controller.signal);
        controller.signal.throwIfAborted();
        const original = await readOriginalImage(response, item.fileName ?? 'gaia-image', controller.signal);
        saveOriginalImage(original.blob, original.fileName);
      })().catch(() => {
        if (downloads.current.has(item.mediaId)) setDownloadErrors(current => ({ ...current, [item.mediaId]: true }));
      }).finally(() => {
        window.clearTimeout(timeout);
        if (downloads.current.delete(item.mediaId)) setDownloading(current => ({ ...current, [item.mediaId]: false }));
      });
      return;
    }
    if (!isExpiringSoon(item.urlExpiresAt)) return;
    event.preventDefault();
    const pendingWindow = window.open('about:blank', '_blank');
    if (pendingWindow) pendingWindow.opener = null;
    void refresh(item.mediaId).then(url => {
      if (url && pendingWindow) pendingWindow.location.replace(musicResult ? createMediaDownloadUrl(url) : url);
      else pendingWindow?.close();
    });
  };

  return (
    <section className="tool-result-media" aria-label="Tool output files">
      <div className="tool-result-media__title">{musicResult ? 'Generated music' : getResultTitle(items.length, imageResult, videoResult)}</div>
      {layerSource && <LayerEditor source={layerSource} models={layerModels} layerDocumentId={layerDocumentId} onClose={() => setLayerSource(undefined)} />}
      {editorError && <span role="alert">{editorError}</span>}
      {items.map(item => {
        const url = refreshedUrls[item.mediaId] ?? item.url;
        const label = item.fileName ?? `${item.type} output`;
        const canUseForEdit = item.type === 'image' && ['image/png', 'image/jpeg', 'image/webp'].includes(item.mimeType ?? '');
        const downloadLabel = item.type === 'image' || musicResult ? 'Download' : label;
        const downloadLink = <a href={musicResult ? createMediaDownloadUrl(url) : url} target="_blank" rel="noopener noreferrer" download
          title={label} aria-label={`Download ${label}`} aria-disabled={downloading[item.mediaId] || undefined} onClick={event => download(event, item)}>
          <DownloadIcon fontSize="small" aria-hidden="true" />
          <span>{downloading[item.mediaId] ? 'Downloading…' : downloadLabel}</span>
        </a>;
        if (musicResult) {
          const format = item.mimeType === 'audio/mpeg' ? 'MP3' : item.mimeType === 'audio/wav' ? 'WAV' : item.mimeType;
          return (
            <div className="tool-result-media__item tool-result-media__item--music" key={item.mediaId}>
              <ToolPlayer audioLabel="Generated music" url={url} recover={() => refresh(item.mediaId)} />
              <div className="tool-result-media__music-actions">
                <Link to={'/library?music=' + encodeURIComponent(item.mediaId)}>
                  <InfoOutlined fontSize="small" aria-hidden="true" /> Music details
                </Link>
                {downloadLink}
                <span className="tool-result-media__metadata">
                  {[format, formatFileSize(item.fileSize)].filter(Boolean).join(' · ')}
                </span>
              </div>
            </div>
          );
        }

        return (
          <div className={`tool-result-media__item${item.type === 'image' ? ' tool-result-media__item--image' : ''}`} key={item.mediaId}>
            {item.type === 'image' && <ToolImagePreview url={url} label={label} recover={() => refresh(item.mediaId)} />}
            {item.type === 'image' && <div className="tool-result-media__image-actions">
              {(layerDocumentId || (hasLayerCandidate && layerChoices(item, layerModels).length > 0)) &&
                <button type="button" className="use-image-for-edit" aria-haspopup="dialog"
                  disabled={Boolean(opening)} onClick={() => void openLayers(item.mediaId)}>
                  <LayersOutlined aria-hidden="true" fontSize="inherit" />
                  {opening === item.mediaId ? 'Opening…' : layerDocumentId ? 'Open layers' : 'Edit layers'}
                </button>}
              {canUseForEdit && <UseImageForEditButton mediaId={item.mediaId} />}
              {downloadLink}
            </div>}
            {item.type === 'audio' && <ToolPlayer audioLabel={label}
              url={url} recover={() => refresh(item.mediaId)} />}
            {item.type === 'video' && <ToolPlayer url={url} recover={() => refresh(item.mediaId)} />}
            {item.type !== 'image' && downloadLink}
            {downloadErrors[item.mediaId] && <span role="alert">Could not download this image. Try again.</span>}
            <span className="tool-result-media__metadata">
              {[item.mimeType, formatFileSize(item.fileSize)].filter(Boolean).join(' · ')}
            </span>
          </div>
        );
      })}
    </section>
  );
};

export default ToolResultMedia;
