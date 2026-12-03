import { Modal } from '@mui/material';
import React, { useMemo } from 'react';
import CloseIcon from '@mui/icons-material/Close';
import ArrowBackIosNewIcon from '@mui/icons-material/ArrowBackIosNew';
import ArrowForwardIosIcon from '@mui/icons-material/ArrowForwardIos';
import './PhotoViewer.css';

export interface PhotoViewerProps {
  images: string[];
  filenames?: string[];
  currentIndex: number;
  onClose: () => void;
  onPrev: () => void;
  onNext: () => void;
  onImageError?: (index: number) => void;
  onImageLoad?: (index: number) => void;
}

const PhotoViewer: React.FC<PhotoViewerProps> = ({
  images,
  filenames,
  currentIndex,
  onClose,
  onPrev,
  onNext,
  onImageError,
  onImageLoad,
}) => {
  const { prevIndex, nextIndex } = useMemo(() => {
    const hasPrev = currentIndex > 0;
    const hasNext = currentIndex < images.length - 1;
    return {
      prevIndex: hasPrev ? currentIndex - 1 : null,
      nextIndex: hasNext ? currentIndex + 1 : null,
    };
  }, [currentIndex, images.length]);

  const leftSlot =
    prevIndex !== null ? (
      <button
        type="button"
        tabIndex={-1}
        onClick={onPrev}
        className="unstyled-button photo-viewer-peek-wrapper left"
        aria-label={`Go to previous preview (${prevIndex + 1})`}
      >
        <img
          src={images[prevIndex]}
          alt={`Preview ${prevIndex + 1}`}
          className="photo-viewer-peek"
          onLoad={() => onImageLoad?.(prevIndex)}
          onError={() => onImageError?.(prevIndex)}
        />
      </button>
    ) : (
      <div className="photo-viewer-placeholder" />
    );

  const rightSlot =
    nextIndex !== null ? (
      <button
        type="button"
        tabIndex={-1}
        onClick={onNext}
        className="unstyled-button photo-viewer-peek-wrapper right"
        aria-label={`Go to next preview (${nextIndex + 1})`}
      >
        <img
          src={images[nextIndex]}
          alt={`Preview ${nextIndex + 1}`}
          className="photo-viewer-peek"
          onLoad={() => onImageLoad?.(nextIndex)}
          onError={() => onImageError?.(nextIndex)}
        />
      </button>
    ) : (
      <div className="photo-viewer-placeholder" />
    );

  return (
    <Modal open onClose={onClose} className="photo-viewer-overlay"
      slotProps={{ backdrop: { sx: { backgroundColor: 'rgba(12, 12, 12, 0.92)' } } }}>
      <div className="photo-viewer-stage" role="dialog" tabIndex={-1} aria-modal="true" aria-label="Image viewer"
        onKeyDown={event => {
          if (event.key === 'ArrowLeft' && prevIndex !== null) onPrev();
          if (event.key === 'ArrowRight' && nextIndex !== null) onNext();
        }}>
        {leftSlot}

        <img
          className="photo-viewer-current"
          src={images[currentIndex]}
          alt={filenames?.[currentIndex] || `Image ${currentIndex + 1}`}
          onLoad={() => onImageLoad?.(currentIndex)}
          onError={() => onImageError?.(currentIndex)}
        />
        <span className="photo-viewer-count" aria-live="polite" aria-atomic="true">
          <span className="visually-hidden">{filenames?.[currentIndex]} </span>
          {currentIndex + 1} / {images.length}
        </span>
        {rightSlot}

        <button
          className="photo-viewer-arrow left"
          aria-disabled={prevIndex === null}
          tabIndex={prevIndex === null ? -1 : 0}
          onClick={() => { if (prevIndex !== null) onPrev(); }}
          aria-label="Previous"
        >
          <ArrowBackIosNewIcon fontSize="inherit" />
        </button>

        <button
          className="photo-viewer-arrow right"
          aria-disabled={nextIndex === null}
          tabIndex={nextIndex === null ? -1 : 0}
          onClick={() => { if (nextIndex !== null) onNext(); }}
          aria-label="Next"
        >
          <ArrowForwardIosIcon fontSize="inherit" />
        </button>

        <button
          className="photo-viewer-close"
          onClick={onClose}
          aria-label="Close"
        >
          <CloseIcon fontSize="inherit" />
        </button>
      </div>
    </Modal>
  );
};

export default PhotoViewer;
