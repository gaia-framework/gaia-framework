import { Modal } from 'react-bootstrap';
import { FiX } from 'react-icons/fi';
import './IdentityDialogs.css';

export function IdentityDialogHeader({
  title,
  onClose,
  id,
}: Readonly<{
  title: string;
  onClose: () => void;
  id?: string;
}>) {
  return (
    <Modal.Header>
      <Modal.Title id={id}>{title}</Modal.Title>
      <button type="button" className="identity-dialog-close" aria-label="Close" onClick={onClose}>
        <FiX aria-hidden="true" />
      </button>
    </Modal.Header>
  );
}
