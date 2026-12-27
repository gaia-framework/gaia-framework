import { useEffect, useRef, useState } from 'react';
import { FiX } from 'react-icons/fi';
import type { CodeAttachment } from '@gaia-framework/code-preview-client';

type Props = {
  file: CodeAttachment;
  url?: string;
  close: () => void;
  retry?: () => void;
};

export function MediaPreview({ file, url, close, retry }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [unreadable, setUnreadable] = useState(false);
  const { name, mimeType } = file;

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  const media = { src: url, onError: () => setUnreadable(true) };

  return (
    <dialog ref={dialog} className="media-preview" aria-label={name} onClose={close}>
      <header>
        <strong>{name}</strong>
        <button type="button" className="icon" aria-label="Close attachment" onClick={() => dialog.current?.close()}>
          <FiX />
        </button>
      </header>
      {retry ? (
        <p role="alert">
          Attachment unavailable. <button type="button" onClick={retry}>Retry</button>
        </p>
      ) : unreadable ? (
        <p role="alert">This browser couldn’t preview the file. Check the file and its format.</p>
      ) : !url ? (
        <p role="status">Loading attachment…</p>
      ) : mimeType.startsWith('image/') ? (
        <img alt={name} {...media} />
      ) : mimeType.startsWith('video/') ? (
        <video {...media} controls playsInline aria-label={name} />
      ) : (
        <audio {...media} controls aria-label={name} />
      )}
    </dialog>
  );
}
