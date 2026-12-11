import WorkspacePageHeader from '../../components/Layout/WorkspacePageHeader';
import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { CircularProgress, Menu, MenuItem, Typography } from '@mui/material';
import type { ApiClientError, MediaDto, MediaType, ImageGenerationModelInfo, VideoGenerationModelInfo } from '@gaia-framework/browser-sdk';
import { toast } from 'react-toastify';
import { useTheme } from '../../hooks/useTheme';
import { useServices } from '../../hooks/useServices';
import DeleteItemDialog from '../../components/Modals/DeleteItemDialog';
import LayerEditor from '../../components/Media/LayerEditor/LayerEditor';
import ImageComposer from './ImageComposer';
import LibraryImageUpload from './LibraryImageUpload';
import VideoComposer from './VideoComposer';
import VideoDetails from './VideoDetails';
import { useSearchParams } from 'react-router-dom';
import { Modal, Button } from 'react-bootstrap';
import PhotoViewer from './PhotoViewer';
import AddIcon from '@mui/icons-material/Add';
import MoreHorizIcon from '@mui/icons-material/MoreHoriz';
import { useSelectImageForEdit } from '../../hooks/useSelectImageForEdit';
import './LibraryPage.css';
import './PhotoViewer.css';
import { MediaDeliveryRecoveryGate } from '../../utils/MediaDeliveryRecoveryGate';

const PAGE_SIZE = 48;

const LibraryPage: React.FC = () => {
  const { theme } = useTheme();
  const { mediaService, videoRenderService } = useServices();
  const renders = React.useSyncExternalStore(videoRenderService.subscribe, videoRenderService.getSnapshot);
  const [params, setParams] = useSearchParams();
  const videoId = params.get('video');
  const [clip, setClip] = useState<MediaDto>();
  const [clipError, setClipError] = useState('');
  useEffect(() => {
    setClip(undefined);
    setClipError('');
    if (!videoId) return;
    const request = new AbortController();
    mediaService.getMedia(videoId, request.signal).then(media => {
      if (request.signal.aborted) return;
      if (media.type === 'video') setClip(media);
      else setClipError('This item is not a video.');
    }).catch(() => {
      if (!request.signal.aborted) setClipError('This video is unavailable.');
    });
    return () => request.abort();
  }, [mediaService, videoId]);
  function closeClip() {
    const next = new URLSearchParams(params);
    next.delete('video');
    setParams(next, { replace: true, preventScrollReset: true });
  }
  const [libraryRevision, setLibraryRevision] = useState(0);
  const [imageModels, setImageModels] = useState<ImageGenerationModelInfo[]>([]);
  const [layerSource, setLayerSource] = useState<MediaDto>();
  const [imageComposer, setImageComposer] = useState(false);
  const [videoModels, setVideoModels] = useState<VideoGenerationModelInfo[]>([]);
  useEffect(() => {
    let active = true;
    void mediaService.listImageModels().then(({ models }) => {
      if (active) setImageModels(models);
    }).catch(() => { if (active) setImageModels([]); });
    void mediaService.listVideoModels().then(({models}) => {
      if (active) setVideoModels(models);
    }).catch(() => { if (active) setVideoModels([]); });
    return () => { active = false; };
  }, [mediaService]);
  const [videoComposer, setVideoComposer] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<MediaDto | null>(null);
  const [items, setItems] = useState<MediaDto[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [selectedType, setSelectedType] = useState<'all' | MediaType>('all');
  const [sortOrder, setSortOrder] = useState<'newest' | 'oldest'>('newest');
  const searchInput = useRef<HTMLInputElement>(null);
  const queryGeneration = useRef(0);
  const loadMoreInFlight = useRef(false);
  const mediaRefreshes = useRef(new Map<string, Promise<MediaDto | null>>());
  const mediaRecoveryGate = useRef(new MediaDeliveryRecoveryGate());

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(searchQuery.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [searchQuery]);

  const fetchPage = useCallback((cursor?: string) => mediaService.listMedia({
      cursor,
      limit: PAGE_SIZE,
      query: debouncedQuery || undefined,
      type: selectedType === 'all' ? undefined : selectedType,
      sort: sortOrder,
    }), [debouncedQuery, mediaService, selectedType, sortOrder]);

  useEffect(() => {
    const generation = ++queryGeneration.current;
    setLoading(true);
    setError(null);
    void fetchPage()
      .then(response => {
        if (generation !== queryGeneration.current) return;
        setItems(response.items);
        setNextCursor(response.nextCursor);
        mediaRecoveryGate.current.reset();
      })
      .catch((cause: unknown) => {
        if (generation !== queryGeneration.current) return;
        setItems([]);
        setNextCursor(null);
        setError(cause instanceof Error && 'status' in cause && cause.status === 401
          ? 'Your session expired. Sign in again to open your Media Library.'
          : 'Media Library is unavailable right now.');
      })
      .finally(() => {
        if (generation === queryGeneration.current) setLoading(false);
      });
  }, [fetchPage, libraryRevision, renders.revision]);

  const imageItems = useMemo(() => items.filter(item => item.type === 'image'), [items]);
  const activeViewerIndex = viewerIndex !== null && viewerIndex < imageItems.length ? viewerIndex : null;

  const refreshMedia = (id: string, failedUrl?: string): Promise<MediaDto | null> => {
    if (failedUrl && !mediaRecoveryGate.current.beginRecovery(id)) return Promise.resolve(null);
    const inFlight = mediaRefreshes.current.get(id);
    if (inFlight) return inFlight;
    const refresh = mediaService.getMedia(id)
      .then(refreshed => {
        if (failedUrl && refreshed.signedUrl === failedUrl) {
          mediaRecoveryGate.current.markRecoveryFailed(id);
          return null;
        }
        setItems(previous => previous.map(item => item.id === id ? refreshed : item));
        return refreshed;
      })
      .catch(() => {
        mediaRecoveryGate.current.markRecoveryFailed(id);
        toast.error('Media is no longer available.');
        return null;
      })
      .finally(() => mediaRefreshes.current.delete(id));
    mediaRefreshes.current.set(id, refresh);
    return refresh;
  };

  const dismissItem = (id: string) => {
    const focusedCard = document.activeElement?.closest<HTMLElement>('.media-card');
    if (focusedCard?.dataset.mediaId === id) {
      const neighbor = focusedCard.nextElementSibling ?? focusedCard.previousElementSibling;
      const nextAction = neighbor?.querySelector<HTMLButtonElement>('.media-more');
      (nextAction ?? searchInput.current)?.focus();
    }
    setItems(previous => previous.filter(item => item.id !== id));
  };

  const removeFromLibrary = async (id: string) => {
    try {
      await mediaService.removeFromLibrary(id);
      dismissItem(id);
      toast.success('Removed from Library');
    } catch {
      toast.error('Could not remove this item from Library.');
    }
  };

  const deletePermanently = async (id: string) => {
    try {
      await mediaService.deleteMedia(id);
      dismissItem(id);
      toast.success('Media deleted permanently');
    } catch (error) {
      const apiError = error as ApiClientError;
      toast.error(apiError.code === 'media_in_use'
        ? 'This item is still used by a conversation or Run. Remove it from Library instead.'
        : 'Could not delete this media item.');
    }
  };

  const downloadMedia = async (item: MediaDto, pendingWindow: Window | null) => {
    const current = isExpiringSoon(item.signedUrlExpiresAt)
      ? await refreshMedia(item.id)
      : item;
    if (current && pendingWindow) pendingWindow.location.replace(createMediaDownloadUrl(current.signedUrl));
    else pendingWindow?.close();
  };

  const loadMore = async () => {
    if (!nextCursor || loadingMore || loadMoreInFlight.current) return;
    loadMoreInFlight.current = true;
    setLoadingMore(true);
    try {
      const generation = queryGeneration.current;
      const response = await fetchPage(nextCursor);
      if (generation !== queryGeneration.current) return;
      setItems(previous => [...previous, ...response.items]);
      setNextCursor(response.nextCursor);
    } catch {
      toast.error('Could not load more media.');
    } finally {
      loadMoreInFlight.current = false;
      setLoadingMore(false);
    }
  };

  let libraryContent: React.ReactNode;
  if (loading) {
    libraryContent = <div className="loading-container"><CircularProgress /></div>;
  } else if (error) {
    libraryContent = <div className="no-media-text" role="alert">{error}</div>;
  } else if (items.length === 0) {
    libraryContent = <Typography className="no-media-text">No media matches these filters.</Typography>;
  } else {
    libraryContent = (
      <div className="media-grid">
        {items.map(item => (
          <MediaCard
            key={item.id}
            item={item}
            onOpenVideo={() => {
              const next = new URLSearchParams(params);
              next.set('video', item.id);
              setParams(next, { replace: true, preventScrollReset: true });
            }}
            onEditLayers={item.type === 'image' && imageModels.some(m => m.id === item.generationModel && m.capabilities?.supportsLayerEditor)
              ? () => setLayerSource(item) : undefined}
            onOpenImage={() => setViewerIndex(imageItems.findIndex(image => image.id === item.id))}
            onRefresh={(failedUrl) => refreshMedia(item.id, failedUrl)}
            onDeliveryReady={() => mediaRecoveryGate.current.markDeliveryReady(item.id)}
            onDownload={(pendingWindow) => downloadMedia(item, pendingWindow)}
            onRemove={() => removeFromLibrary(item.id)}
            onDelete={() => setDeleteTarget(item)}
          />
        ))}
      </div>
    );
  }

  return (
    <div className={`library-page ${theme}`}>
      <div className="library-content workspace-page-scroll">
        <WorkspacePageHeader title="Media Library">
          <LibraryImageUpload onSaved={() => setLibraryRevision(value => value + 1)} />
          {imageModels.length > 0 && <button type="button" className="library-create-video" onClick={() => setImageComposer(true)}><AddIcon aria-hidden="true" fontSize="small" />Create image</button>}
          {videoModels.length > 0 && <button type="button" className="library-create-video" onClick={() => setVideoComposer(true)}><AddIcon aria-hidden="true" fontSize="small" />Create video</button>}
        </WorkspacePageHeader>
        {!!renders.pending.length && (
          <section aria-label="Videos in progress" className="mb-3">
            {renders.pending.map(render => (
              <div key={render.id} role="status" className="border rounded p-3 mb-2">
                <CircularProgress size={16} aria-hidden="true" /> <strong>Generating video</strong>
                <div className="text-truncate" title={render.prompt}>{render.prompt}</div>
              </div>
            ))}
          </section>
        )}
        {renders.notice && <p role="alert">{renders.notice}</p>}
        <div className="library-toolbar">
          <label className="library-toolbar-search">
            <span className="library-toolbar-label">Search</span>
            <input ref={searchInput} type="search" value={searchQuery} onChange={event => setSearchQuery(event.target.value)} placeholder="Filename, prompt, model, type, or origin" className="library-toolbar-input" />
          </label>
          <label className="library-toolbar-field">
            <span className="library-toolbar-label">Type</span>
            <select value={selectedType} onChange={event => setSelectedType(event.target.value as 'all' | MediaType)} className="library-toolbar-select">
              <option value="all">All media</option>
              <option value="image">Images</option>
              <option value="audio">Audio</option>
              <option value="video">Video</option>
              <option value="document">Documents</option>
              <option value="file">Files</option>
            </select>
          </label>
          <label className="library-toolbar-field">
            <span className="library-toolbar-label">Sort</span>
            <select value={sortOrder} onChange={event => setSortOrder(event.target.value as 'newest' | 'oldest')} className="library-toolbar-select">
              <option value="newest">Newest first</option>
              <option value="oldest">Oldest first</option>
            </select>
          </label>
        </div>

        {libraryContent}

        {nextCursor && !loading && (
          <div className="library-load-more">
            <button type="button" className="media-secondary-button" onClick={loadMore} disabled={loadingMore}>
              {loadingMore ? 'Loading...' : 'Load more'}
            </button>
          </div>
        )}
      </div>

      {layerSource && <LayerEditor source={layerSource} onClose={() => setLayerSource(undefined)} />}
      {videoId && <Modal show centered scrollable size="xl" dialogClassName="library-video-dialog" onHide={closeClip} data-bs-theme={theme} aria-label="Video details">
        <Modal.Header closeButton><Modal.Title>Video details</Modal.Title></Modal.Header>
        <Modal.Body>
          {clip?.id === videoId ? <VideoDetails key={clip.id} clip={clip} size={formatBytes(clip.fileSize)} />
            : <p role="status">{clipError || 'Loading video…'}</p>}
        </Modal.Body>
        <Modal.Footer><Button onClick={closeClip}>Done</Button></Modal.Footer>
      </Modal>}
      {imageComposer && <ImageComposer models={imageModels} onClose={() => setImageComposer(false)}
        onGenerated={() => setLibraryRevision(value => value + 1)} />}
      {videoComposer && <VideoComposer models={videoModels} onClose={() => setVideoComposer(false)}
        onUploaded={() => setLibraryRevision(value => value + 1)} />}
      {deleteTarget && <DeleteItemDialog kind="media item" name={deleteTarget.fileName || mediaTitle(deleteTarget)} onDismiss={() => setDeleteTarget(null)}
        onConfirm={() => deletePermanently(deleteTarget.id)} />}
      {activeViewerIndex !== null && (
        <PhotoViewer
          images={imageItems.map(item => item.signedUrl)}
          filenames={imageItems.map(item => item.fileName)}
          currentIndex={activeViewerIndex}
          onClose={() => setViewerIndex(null)}
          onPrev={() => setViewerIndex(index => index === null ? null : Math.max(0, index - 1))}
          onNext={() => setViewerIndex(index => index === null ? null : Math.min(imageItems.length - 1, index + 1))}
          onImageError={(index) => {
            const media = imageItems[index];
            if (media) void refreshMedia(media.id, media.signedUrl);
          }}
          onImageLoad={(index) => mediaRecoveryGate.current.markDeliveryReady(imageItems[index]?.id)}
        />
      )}
    </div>
  );
};

interface MediaCardProps {
  item: MediaDto;
  onOpenImage: () => void;
  onOpenVideo: () => void;
  onEditLayers?: () => void;
  onRefresh: (failedUrl?: string) => Promise<MediaDto | null>;
  onDeliveryReady: () => void;
  onDownload: (pendingWindow: Window | null) => Promise<void>;
  onRemove: () => void;
  onDelete: () => void;
}

function mediaTitle(item: MediaDto) {
  const prompt = item.prompt?.trim();
  const promptTitle = prompt && prompt.length > 80 ? `${prompt.slice(0, 80).trimEnd()}…` : prompt;
  return (item.origin === 'generated' && promptTitle) || item.fileName || promptTitle || item.type;
}

const MediaCard: React.FC<MediaCardProps> = ({ item, onOpenImage, onOpenVideo, onEditLayers, onRefresh, onDeliveryReady, onDownload, onRemove, onDelete }) => {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const menuId = useId();
  const inlinePlayer = useRef<HTMLVideoElement>(null);
  const [videoRevision, setVideoRevision] = useState(0);
  const selectImage = useSelectImageForEdit();
  const title = mediaTitle(item);
  const prompt = item.prompt?.trim();
  const origin = item.origin.replaceAll('_', ' ');
  const created = new Date(item.createdAt);
  const closeAndRun = (action: () => void) => {
    setAnchor(null);
    action();
  };
  const handleMediaError = () => { void onRefresh(item.signedUrl); };
  const handleDownload = (event: React.MouseEvent<HTMLAnchorElement>) => {
    if (!isExpiringSoon(item.signedUrlExpiresAt)) return;
    event.preventDefault();
    const pendingWindow = window.open('about:blank', '_blank');
    if (pendingWindow) pendingWindow.opener = null;
    void onDownload(pendingWindow);
  };
  return (
    <article className="media-card" data-media-id={item.id} aria-label={title}>
      <div className={`media-card-image-wrapper media-card-image-wrapper-${item.type} loaded`}>
        {item.type === 'image' && <button type="button" onClick={onOpenImage} className="media-image-button" aria-label={`Open image viewer for ${title}`}><img src={item.signedUrl} alt="" className="media-image loaded" loading="lazy" onLoad={onDeliveryReady} onError={handleMediaError} /></button>}
        {item.type === 'audio' && <audio controls preload="metadata" src={item.signedUrl} onLoadedMetadata={onDeliveryReady} onError={handleMediaError} />} {/* NOSONAR -- user media has no caption-track contract yet. */}
        {item.type === 'video' && <video ref={inlinePlayer} key={videoRevision} aria-label={title} controls playsInline preload="metadata" src={item.signedUrl} onLoadedData={onDeliveryReady} onError={handleMediaError} />} {/* NOSONAR -- user media has no caption-track contract yet. */}
        {(item.type === 'document' || item.type === 'file') && <div className="media-document-preview">{item.mimeType}</div>}

      </div>
      <div className="media-info">
        <h2 className="media-title" title={title}>{title}</h2>
        <div className="media-summary">
          <span className="media-origin">{origin}</span>
          <span aria-hidden="true">·</span>
          <time dateTime={item.createdAt} title={created.toLocaleString()}>{created.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</time>
          <span aria-hidden="true">·</span>
          <span>{formatBytes(item.fileSize)}</span>
        </div>
        {item.type === 'video' ? (
          <button className="media-video-details" type="button" aria-haspopup="dialog" aria-label={`Details for ${title}`}
            onClick={() => {
              if (inlinePlayer.current && !inlinePlayer.current.paused) inlinePlayer.current.pause();
              onOpenVideo();
            }}>Details</button>
        ) : <details className="media-details">
          <summary aria-label={`Details for ${title}`}>Details</summary>
          <dl>
            {item.fileName && <><dt>Filename</dt><dd>{item.fileName}</dd></>}
            <dt>Type</dt><dd>{item.mimeType}</dd>
            <dt>Created</dt><dd>{created.toLocaleString()}</dd>
            {item.resolution && <><dt>Dimensions</dt><dd>{item.resolution.width} × {item.resolution.height}</dd></>}
            {item.generationModel && <><dt>Model</dt><dd>{item.generationModel}</dd></>}
            {prompt && <><dt>Prompt</dt><dd>{prompt}</dd></>}
          </dl>
        </details>}
        <div className="media-actions">
          <a href={createMediaDownloadUrl(item.signedUrl)} aria-label={`Download ${item.fileName || title}`} download={item.fileName} target="_blank" rel="noopener noreferrer" className="media-download-inline" onClick={handleDownload}>Download</a>
          {onEditLayers && <button type="button" className="media-download-inline" onClick={onEditLayers}>Edit layers</button>}
          <button type="button" className="media-more" aria-label={`More actions for ${title}`}
            aria-haspopup="menu" aria-expanded={Boolean(anchor)} aria-controls={anchor ? menuId : undefined}
            onClick={event => setAnchor(event.currentTarget)}>
            <MoreHorizIcon fontSize="small" />
          </button>
          <Menu anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)}
            container={anchor?.closest('.library-page')}
            anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }} transformOrigin={{ vertical: 'top', horizontal: 'right' }}
            slotProps={{ paper: { className: 'library-menu' }, list: { id: menuId, 'aria-label': `Actions for ${title}` } }}>
            {item.type === 'video' && <MenuItem onClick={() => closeAndRun(async () => {
              if (await onRefresh()) setVideoRevision(revision => revision + 1);
            })}>Reload video</MenuItem>}
            {item.type === 'image' && ['image/png', 'image/jpeg', 'image/webp'].includes(item.mimeType) &&
              <MenuItem onClick={() => closeAndRun(() => selectImage(item.id))}>Use for edit</MenuItem>}
            <MenuItem onClick={() => closeAndRun(onRemove)}>
              <span>Remove from Library<small>Keep the file in existing conversations.</small></span>
            </MenuItem>
            <MenuItem className="library-menu-delete" onClick={() => closeAndRun(onDelete)}>Delete permanently</MenuItem>
          </Menu>
        </div>
      </div>
    </article>
  );
};

const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) { value /= 1024; index += 1; }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[index]}`;
};

const isExpiringSoon = (expiresAt: string): boolean => {
  const expiry = new Date(expiresAt).getTime();
  return !Number.isFinite(expiry) || expiry <= Date.now() + 30_000;
};

export const createMediaDownloadUrl = (signedUrl: string): string => {
  const url = new URL(signedUrl, window.location.origin);
  url.searchParams.set('download', '1');
  return url.toString();
};

export default LibraryPage;
