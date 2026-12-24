import { useNotifications } from '../../hooks/useNotifications';
import WorkspacePageHeader from '../../components/Layout/WorkspacePageHeader';
import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { CircularProgress, Menu, MenuItem } from '@mui/material';
import type { ApiClientError, MediaDto, ImageGenerationModelInfo, MusicGenerationModelInfo, VideoGenerationModelInfo } from '@gaia-framework/browser-sdk';
import { toast } from 'react-toastify';
import { useTheme } from '../../hooks/useTheme';
import { useServices } from '../../hooks/useServices';
import DeleteItemDialog from '../../components/Modals/DeleteItemDialog';
import LayersOutlined from '@mui/icons-material/LayersOutlined';
import { layerChoices } from '../../components/Media/LayerEditor/layerModels';
import LayerEditor from '../../components/Media/LayerEditor/LayerEditor';
import ImageComposer from './ImageComposer';
import { useImageEditors, type ImageStart } from './ImageReferences';
import LibraryImageUpload from './LibraryImageUpload';
import MusicComposer from './MusicComposer';
import SavedAudio from './SavedAudio';
import MusicNoteOutlined from '@mui/icons-material/MusicNoteOutlined';
import VideoComposer from './VideoComposer';
import { videoShortcuts, type VideoStart } from './VideoReferenceOptions';
import MediaDetails from './MediaDetails';
import { useSearchParams } from 'react-router-dom';
import PhotoViewer from './PhotoViewer';
import ImageOutlined from '@mui/icons-material/ImageOutlined';
import VideocamOutlined from '@mui/icons-material/VideocamOutlined';
import DownloadOutlined from '@mui/icons-material/DownloadOutlined';
import InfoOutlined from '@mui/icons-material/InfoOutlined';
import InsertDriveFileOutlined from '@mui/icons-material/InsertDriveFileOutlined';
import PhotoLibraryOutlined from '@mui/icons-material/PhotoLibraryOutlined';
import SearchOutlined from '@mui/icons-material/SearchOutlined';
import PlayArrowRounded from '@mui/icons-material/PlayArrowRounded';
import SortRounded from '@mui/icons-material/SortRounded';
import { formatBytes, mediaTitle, IMAGE_UPLOAD_TYPES } from './mediaPresentation';
import MoreHorizIcon from '@mui/icons-material/MoreHoriz';
import { useSelectImageForEdit } from '../../hooks/useSelectImageForEdit';
import './LibraryPage.css';
import './PhotoViewer.css';
import { MediaDeliveryRecoveryGate } from '../../utils/MediaDeliveryRecoveryGate';
import { createMediaDownloadUrl } from '../../utils/mediaDownload';

const PAGE_SIZE = 48;
const mediaTypes = {
  all: 'All media',
  image: 'Images',
  video: 'Videos',
  audio: 'Audio',
  document: 'Documents',
  file: 'Files',
} as const;
type Filter = keyof typeof mediaTypes;
const filters = Object.keys(mediaTypes) as Filter[];

const LibraryPage: React.FC = () => {
  const { theme } = useTheme();
  const { mediaService, libraryRenderService } = useServices();
  const { notifications } = useNotifications();
  const lastSavedRender = notifications.find(item => item.type === 'media.video_saved' || item.type === 'media.music_saved')?.id;
  const renders = React.useSyncExternalStore(libraryRenderService.subscribe, libraryRenderService.getSnapshot);
  const [params, setParams] = useSearchParams();
  const musicId = params.get('music');
  const videoId = params.get('video');
  const linkedMediaId = musicId || videoId || params.get('media');
  const [clip, setClip] = useState<MediaDto>();
  const [clipError, setClipError] = useState('');
  useEffect(() => {
    setClip(undefined);
    setClipError('');
    if (!linkedMediaId) return;
    const request = new AbortController();
    mediaService.getMedia(linkedMediaId, request.signal).then(media => {
      if (request.signal.aborted) return;
      if (musicId ? media.type === 'audio' : !videoId || media.type === 'video') setClip(media);
      else setClipError(musicId ? 'This item is not audio.' : 'This item is not a video.');
    }).catch(() => {
      if (!request.signal.aborted) setClipError(musicId ? 'This track is unavailable.' : videoId ? 'This video is unavailable.' : 'This media item is unavailable.');
    });
    return () => request.abort();
  }, [mediaService, linkedMediaId, musicId, videoId]);
  function closeClip() {
    const next = new URLSearchParams(params);
    next.delete('video');
    next.delete('music');
    next.delete('media');
    setParams(next, { replace: true, preventScrollReset: true });
  }
  const [libraryRevision, setLibraryRevision] = useState(0);
  const [imageModels, setImageModels] = useState<ImageGenerationModelInfo[]>([]);
  const [layerSource, setLayerSource] = useState<MediaDto>();
  const [imageComposer, setImageComposer] = useState<{ start?: ImageStart }>();
  const editors = useImageEditors(imageModels);
  const [musicModels, setMusicModels] = useState<MusicGenerationModelInfo[]>([]);
  const [musicComposer, setMusicComposer] = useState<{ edit?: MediaDto }>();
  const [videoModels, setVideoModels] = useState<VideoGenerationModelInfo[]>([]);
  useEffect(() => {
    let active = true;
    void mediaService.listImageModels().then(({ models }) => {
      if (active) setImageModels(models);
    }).catch(() => { if (active) setImageModels([]); });
    void mediaService.listMusicModels().then(({ models }) => {
      if (active) setMusicModels(models);
    }).catch(() => { if (active) setMusicModels([]); });
    void mediaService.listVideoModels().then(({models}) => {
      if (active) setVideoModels(models);
    }).catch(() => { if (active) setVideoModels([]); });
    return () => { active = false; };
  }, [mediaService]);
  const [videoComposer, setVideoComposer] = useState<{ start?: VideoStart }>();
  const [detailItem, setDetailItem] = useState<MediaDto>();
  const selectedMedia = linkedMediaId ? (clip?.id === linkedMediaId ? clip : undefined) : detailItem;
  const [deleteTarget, setDeleteTarget] = useState<MediaDto | null>(null);
  const [items, setItems] = useState<MediaDto[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [selectedType, setSelectedType] = useState<Filter>('all');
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

  // A background completion should refresh the results without unmounting active players.
  const previousQuery = useRef(fetchPage);
  useEffect(() => {
    const generation = ++queryGeneration.current;
    if (previousQuery.current !== fetchPage) setLoading(true);
    previousQuery.current = fetchPage;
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
  }, [fetchPage, libraryRevision, renders.revision, lastSavedRender]);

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

  const filtered = Boolean(debouncedQuery) || selectedType !== 'all';
  const resetFilters = () => {
    setSelectedType('all');
    setSearchQuery('');
    setDebouncedQuery('');
    searchInput.current?.focus();
  };

  let libraryContent: React.ReactNode;
  if (loading) {
    libraryContent = <div className="loading-container"><CircularProgress /></div>;
  } else if (error) {
    libraryContent = (
      <div className="library-empty" role="alert">
        <p>{error}</p>
        <button type="button" className="media-secondary-button" onClick={() => setLibraryRevision(value => value + 1)}>Try again</button>
      </div>
    );
  } else if (items.length === 0) {
    libraryContent = (
      <div className="library-empty" role="status">
        <PhotoLibraryOutlined aria-hidden="true" fontSize="large" />
        <h2>{filtered ? 'No matching media' : 'Your library is empty'}</h2>
        {filtered
          ? <button type="button" className="media-secondary-button" onClick={resetFilters}>Clear filters</button>
          : <p>{musicModels.length > 0
            ? 'Create music, upload an image or save media from a conversation to get started.'
            : 'Upload an image or save media from a conversation to get started.'}</p>}
      </div>
    );
  } else {
    libraryContent = (
      <div className="media-grid">
        {items.map(item => (
          <MediaCard
            key={item.id}
            item={item}
            onDetails={() => {
              if (item.type !== 'video') {
                setDetailItem(item);
                return;
              }
              const next = new URLSearchParams(params);
              next.set('video', item.id);
              setParams(next, { replace: true, preventScrollReset: true });
            }}
            onEditLayers={item.type === 'image' && layerChoices(item, imageModels).length > 0
              ? () => setLayerSource(item) : undefined}
            imageEdit={editors.forMedia(item)}
            videoActions={videoShortcuts(item, videoModels)}
            onEditImage={start => setImageComposer({ start })}
            onCreateVideo={start => setVideoComposer({ start })}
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
          {imageModels.length > 0 && (
            <button type="button" className="library-create-video" onClick={() => setImageComposer({})}>
              <ImageOutlined aria-hidden="true" fontSize="small" />Create image
            </button>
          )}
          {videoModels.length > 0 && (
            <button type="button" className="library-create-video" onClick={() => setVideoComposer({})}>
              <VideocamOutlined aria-hidden="true" fontSize="small" />Create video
            </button>
          )}
          {musicModels.length > 0 && (
            <button type="button" className="library-create-video" onClick={() => setMusicComposer({})}>
              <MusicNoteOutlined aria-hidden="true" fontSize="small" />Create music
            </button>
          )}
        </WorkspacePageHeader>
        {!!renders.pending.length && (
          <section aria-label="Media in progress" className="library-renders">
            {renders.pending.map(render => (
              <div key={render.id} role="status" className="library-render">
                <CircularProgress size={16} aria-hidden="true" /> <strong>{render.kind === 'music' ? 'Generating music' : 'Generating video'}</strong>
                <div className="text-truncate" title={render.prompt}>{render.prompt}</div>
              </div>
            ))}
          </section>
        )}
        {renders.notice && <p role="alert">{renders.notice}</p>}
        <div className="library-toolbar">
          <div className="library-filters" role="group" aria-label="Media type">
            {filters.map(type => (
              <button key={type} type="button" aria-pressed={selectedType === type} onClick={() => setSelectedType(type)}>
                {mediaTypes[type]}
              </button>
            ))}
          </div>
          <label className="library-search">
            <SearchOutlined fontSize="small" aria-hidden="true" />
            <input ref={searchInput} type="search" aria-label="Search media" value={searchQuery}
              onChange={event => setSearchQuery(event.target.value)} placeholder="Search media" />
          </label>
          <select className="library-type" aria-label="Type" value={selectedType}
            onChange={event => setSelectedType(event.target.value as Filter)}>
            {filters.map(type => <option key={type} value={type}>{mediaTypes[type]}</option>)}
          </select>
          <label className="library-sort">
            <SortRounded fontSize="small" aria-hidden="true" />
            <select aria-label="Sort" value={sortOrder} onChange={event => setSortOrder(event.target.value as 'newest' | 'oldest')}>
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

      {layerSource && <LayerEditor source={layerSource} models={imageModels} onClose={() => setLayerSource(undefined)} />}
      {(linkedMediaId || detailItem) && (
        <MediaDetails key={linkedMediaId || detailItem?.id} item={selectedMedia} error={linkedMediaId ? clipError : ''}
          music={!!musicId || selectedMedia?.metadata?.music === true}
          onEditMusic={selectedMedia?.metadata?.editable === true &&
            musicModels.some(model => model.id === selectedMedia.generationModel && model.capabilities.editing)
            ? () => {
              setMusicComposer({ edit: selectedMedia });
              setDetailItem(undefined);
              if (linkedMediaId) closeClip();
            } : undefined}
          onClose={() => {
            setDetailItem(undefined);
            if (linkedMediaId) closeClip();
          }} />
      )}
      {musicComposer && <MusicComposer models={musicModels} edit={musicComposer.edit}
        onClose={() => setMusicComposer(undefined)} onUploaded={() => setLibraryRevision(value => value + 1)} />}
      {imageComposer && <ImageComposer models={imageModels} editors={editors} initialReference={imageComposer.start}
        onClose={() => setImageComposer(undefined)}
        onUploaded={() => setLibraryRevision(value => value + 1)}
        onGenerated={() => setLibraryRevision(value => value + 1)} />}
      {videoComposer && (
        <VideoComposer models={videoModels}
          initialReference={videoComposer.start}
          onClose={() => setVideoComposer(undefined)}
          onUploaded={() => setLibraryRevision(value => value + 1)} />
      )}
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
  onDetails: () => void;
  imageEdit?: ImageStart;
  videoActions: ReturnType<typeof videoShortcuts>;
  onEditImage: (start: ImageStart) => void;
  onCreateVideo: (start: VideoStart) => void;
  onEditLayers?: () => void;
  onRefresh: (failedUrl?: string) => Promise<MediaDto | null>;
  onDeliveryReady: () => void;
  onDownload: (pendingWindow: Window | null) => Promise<void>;
  onRemove: () => void;
  onDelete: () => void;
}

const MediaCard: React.FC<MediaCardProps> = ({
  item, onOpenImage, imageEdit, videoActions, onEditImage, onCreateVideo, onDetails, onEditLayers, onRefresh,
  onDeliveryReady, onDownload, onRemove, onDelete,
}) => {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const menuId = useId();
  const inlineAudio = useRef<HTMLAudioElement>(null);
  const inlinePlayer = useRef<HTMLVideoElement>(null);
  const [videoRevision, setVideoRevision] = useState(0);
  const selectImage = useSelectImageForEdit();
  const title = mediaTitle(item);
  const origin = item.origin.replaceAll('_', ' ');
  const created = new Date(item.createdAt);
  function pausePreview() {
    if (inlineAudio.current && !inlineAudio.current.paused) inlineAudio.current.pause();
    if (inlinePlayer.current && !inlinePlayer.current.paused) inlinePlayer.current.pause();
  }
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
        {item.type === 'audio' && <>
          {item.metadata?.music === true && <div className="library-music-label">
            <MusicNoteOutlined fontSize="small" aria-hidden="true" /> Music
            <span>{item.mimeType === 'audio/wav' ? 'WAV' : 'MP3'}</span>
          </div>}
          <SavedAudio item={item} label={`Play ${title}`} playerRef={inlineAudio} />
        </>}
        {item.type === 'video' && (
          <VideoPreview key={videoRevision} player={inlinePlayer} item={item} title={title}
            onReady={onDeliveryReady} onError={handleMediaError} />
        )}
        {(item.type === 'document' || item.type === 'file') && (
          <div className="media-document-preview">
            <InsertDriveFileOutlined fontSize="large" aria-hidden="true" />
            {item.mimeType}
          </div>
        )}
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
        <button className="media-details-button" type="button" aria-haspopup="dialog" aria-label={`Details for ${title}`}
          onClick={() => {
            pausePreview();
            onDetails();
          }}>
          <InfoOutlined fontSize="small" aria-hidden="true" /> Details
        </button>
        <div className="media-actions">
          <a href={createMediaDownloadUrl(item.signedUrl)} aria-label={`Download ${item.fileName || title}`} title="Download"
            download={item.fileName} target="_blank" rel="noopener noreferrer" className="media-download-inline" onClick={handleDownload}>
            <DownloadOutlined fontSize="small" aria-hidden="true" />
          </a>
          {onEditLayers && <button type="button" aria-haspopup="dialog" className="media-download-inline gap-1" onClick={onEditLayers}>
            <LayersOutlined fontSize="small" aria-hidden="true" /> Edit layers
          </button>}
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
            {imageEdit && <MenuItem onClick={() => closeAndRun(() => onEditImage(imageEdit))}>Edit image</MenuItem>}
            {item.type === 'image' && IMAGE_UPLOAD_TYPES.includes(item.mimeType) && (
              <MenuItem onClick={() => closeAndRun(() => selectImage(item.id))}>
                {imageEdit ? 'Edit in chat' : 'Use for edit'}
              </MenuItem>
            )}
            {videoActions.map(({ label, start }) => (
              <MenuItem key={start.mode} onClick={() => closeAndRun(() => {
                pausePreview();
                onCreateVideo(start);
              })}>{label}</MenuItem>
            ))}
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

function VideoPreview({ player, item, title, onReady, onError }: Readonly<{
  player: React.RefObject<HTMLVideoElement | null>;
  item: MediaDto;
  title: string;
  onReady: () => void;
  onError: () => void;
}>) {
  const [playing, setPlaying] = useState(false);
  const [duration, setDuration] = useState(item.duration);
  const seconds = Math.round(duration ?? 0);

  function play() {
    const video = player.current;
    if (!video) return;
    setPlaying(true);
    void video.play().catch(() => {
      setPlaying(false);
      toast.error('Could not play this video. Try Reload video in More actions.');
    });
  }

  return (
    <>
      <video ref={player} aria-label={title} controls={playing} playsInline preload="metadata"
        src={item.signedUrl} onLoadedData={onReady} onError={onError} onPlay={event => event.currentTarget.focus()} onEnded={() => setPlaying(false)}
        onLoadedMetadata={event => {
          const length = event.currentTarget.duration;
          if (Number.isFinite(length)) setDuration(length);
        }} />
      {!playing && (
        <button type="button" className="media-play" aria-label={`Play ${title}`} onClick={play}>
          <PlayArrowRounded aria-hidden="true" />
          {seconds > 0 && <span>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</span>}
        </button>
      )}
    </>
  );
}

const isExpiringSoon = (expiresAt: string): boolean => {
  const expiry = new Date(expiresAt).getTime();
  return !Number.isFinite(expiry) || expiry <= Date.now() + 30_000;
};

export default LibraryPage;
