import React from 'react';
import CloseIcon from '@mui/icons-material/Close';
import { Modal } from '@mui/material';
import './ImageModal.css';

interface ImageModalProps {
  show: boolean;
  onClose: () => void;
  imageSrc: string;
  crossOrigin?: 'anonymous';
}

const ImageModal: React.FC<ImageModalProps> = ({ show, onClose, imageSrc, crossOrigin }) => {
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
      <div className="image-modal-content">
        <img crossOrigin={crossOrigin} src={imageSrc} alt="Full-size view" className="modal-image" />
      </div>
    </div>
    </Modal>
  );
};

export default ImageModal;
