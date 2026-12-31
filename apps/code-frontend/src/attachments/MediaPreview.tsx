import { useEffect, useRef, useState } from 'react';
import { FiX } from 'react-icons/fi';
import type { CodeAttachment } from '@gaia-framework/code-preview-client';

type Props = {
  file: CodeAttachment;
  url?: string;
  close: () => void;
  retry?: () => void;
};

export function MediaPreview({ file, url, close, retry }: Readonly<Props>) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [unreadable, setUnreadable] = useState(false);
  const { name, mimeType } = file;

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  const media = { src: url, onError: () => setUnreadable(true) };

  const previewContent = () => {
    if (retry) {
      return (
        <p role="alert">
          Attachment unavailable. <button type="button" onClick={retry}>Retry</button>
        </p>
      );
    }
    if (unreadable) {
      return <p role="alert">This browser couldn’t preview the file. Check the file and its format.</p>;
    }
    if (!url) return <p><output>Loading attachment…</output></p>;
    if (mimeType.startsWith('image/')) return <img alt={name} {...media} />;
    if (mimeType.startsWith('video/')) {
      return <video {...media} controls playsInline aria-label={name} />;
    }
    return <audio {...media} controls aria-label={name} />;
  };

  return (
    <dialog ref={dialog} className="media-preview" aria-label={name} onClose={close}>
      <header>
        <strong>{name}</strong>
        <button type="button" className="icon" aria-label="Close attachment" onClick={() => dialog.current?.close()}>
          <FiX />
        </button>
      </header>
      {previewContent()}
    </dialog>
  );
}
