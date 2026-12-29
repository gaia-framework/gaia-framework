import React, { useState } from 'react';
import CloseIcon from '@mui/icons-material/Close';
import { Modal } from '@mui/material';
import PaintedSelectionOverlay from '../Chat/Messages/PaintedSelectionOverlay';
import './ImageModal.css';

interface ImageModalProps {
  show: boolean;
  onClose: () => void;
  imageSrc: string;
  crossOrigin?: 'anonymous';
  maskUrl?: string;
}

const ImageModal: React.FC<ImageModalProps> = ({ show, onClose, imageSrc, crossOrigin, maskUrl }) => {
  const [showSelection, setShowSelection] = useState(true);
  const handleOverlayClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.target === e.currentTarget) {
      onClose();
    }
  };

  return (
    <Modal
      open={show}
      onClose={onClose}
      aria-label="Image preview"
      className="image-modal-root"
    >
    <div
      className="image-modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Image preview"
      onClick={handleOverlayClick}
    >
      <button type="button" className="image-modal-close" onClick={onClose} aria-label="Close image preview" autoFocus>
        <CloseIcon />
      </button>
      {maskUrl && <label className="image-modal-selection-toggle">
        <input type="checkbox" checked={showSelection} onChange={event => setShowSelection(event.target.checked)} />
        {"Show painted selection"}
      </label>}
      <div className={`image-modal-content${maskUrl ? ' image-modal-content--painted' : ''}`}>
        <img crossOrigin={crossOrigin} src={imageSrc} alt="Full-size view" className="modal-image" />
        {maskUrl && showSelection && <PaintedSelectionOverlay maskUrl={maskUrl} />}
      </div>
    </div>
    </Modal>
  );
};

export default ImageModal;
