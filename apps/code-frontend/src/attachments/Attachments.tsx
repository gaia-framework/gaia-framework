import { useEffect, useRef, useState } from 'react';
import { FiFilm, FiImage, FiMusic, FiPlus, FiX } from 'react-icons/fi';
import type { CodeAttachment, CodeClient } from '@gaia-framework/code-preview-client';
import type { useAttachments } from './useAttachments';
import { download } from './transfer';
import './attachments.css';

type Draft = ReturnType<typeof useAttachments>;
type Source = { api: CodeClient; session: string };

function useUrl(blob?: Blob) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!blob) {
      setUrl(undefined);
      return;
    }
    const value = URL.createObjectURL(blob);
    setUrl(value);
    return () => URL.revokeObjectURL(value);
  }, [blob]);
  return url;
}

export function FilePicker({ draft, busy }: { draft: Draft; busy: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  if (!draft.available) return null;
  return (
    <>
      <input
        type="file"
        ref={input}
        hidden
        multiple
        accept={draft.accept}
        aria-label="Choose attachments"
        onChange={(event) => {
          if (event.target.files?.length) draft.add(event.target.files);
          event.target.value = '';
        }}
      />
      <button
        type="button"
        className="media-button"
        aria-label="Attach files"
        title="Attach files"
        disabled={busy}
        onClick={() => input.current?.click()}
      >
        <FiPlus />
      </button>
    </>
  );
}

function FileIcon({ file, url }: { file: CodeAttachment; url?: string }) {
  if (file.mimeType.startsWith('image/')) return url ? <img alt="" src={url} /> : <FiImage />;
  return file.mimeType.startsWith('video/') ? <FiFilm /> : <FiMusic />;
}

function DraftItem({ item, draft, busy }: { item: Draft['files'][number]; draft: Draft; busy: boolean }) {
  const url = useUrl(item.kind === 'image' ? item.file : undefined);
  return (
    <div className="media-item">
      <FileIcon file={item.info} url={url} />
      <span title={item.info.name}>{item.info.name}</span>
      <button
        type="button"
        disabled={busy}
        aria-label={'Remove ' + item.info.name}
        onClick={() => draft.remove(item.info.id)}
      >
        <FiX />
      </button>
    </div>
  );
}

export function DraftFiles({ draft, busy }: { draft: Draft; busy: boolean }) {
  return (
    <>
      {!!draft.files.length && (
        <div className="media-files" aria-label="Attached files">
          {draft.files.map((item) => (
            <DraftItem key={item.info.id} item={item} draft={draft} busy={busy} />
          ))}
        </div>
      )}
      {draft.notice && (
        <div className="media-status" role="alert">
          {draft.notice}
          {!draft.unsupported && (
            <button type="button" onClick={draft.dismiss}>
              Dismiss
            </button>
          )}
        </div>
      )}
      {draft.percent !== undefined && (
        <div className="media-status">
          <progress value={draft.percent} max={100} aria-label="Uploading files" />
          {draft.percent}%
          <button type="button" onClick={draft.cancel}>
            Cancel upload
          </button>
        </div>
      )}
    </>
  );
}

export function SavedFiles({ files, ...source }: Source & { files?: CodeAttachment[] }) {
  if (!files?.length) return null;
  return (
    <div className="media-files sent-files">
      {files.map((file) => (
        <SavedItem key={file.id} file={file} {...source} />
      ))}
    </div>
  );
}

function SavedItem({ api, session, file }: Source & { file: CodeAttachment }) {
  const button = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [blob, setBlob] = useState<Blob>();
  const [visible, setVisible] = useState(false);
  const [open, show] = useState(false);
  const [failed, fail] = useState(false);
  const [attempt, retry] = useState(0);
  const url = useUrl(blob);
  const { id, name, mimeType, size } = file;
  const smallImage = mimeType.startsWith('image/') && size <= 4 * 1024 * 1024;

  useEffect(() => {
    if (!smallImage || !button.current || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    observer.observe(button.current);
    return () => observer.disconnect();
  }, [smallImage]);

  const load = open || visible;
  useEffect(() => {
    if (!load) {
      setBlob(undefined);
      return;
    }
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    function read(count: number) {
      download(api, session, { id, name, mimeType, size }, controller.signal)
        .then((value) => {
          if (!controller.signal.aborted) setBlob(value);
        })
        .catch((error) => {
          if (controller.signal.aborted) return;
          if (error?.status === 409 && count < 5)
            timer = setTimeout(() => read(count + 1), 600 * (count + 1));
          else fail(true);
        });
    }
    fail(false);
    read(0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [api, session, id, name, mimeType, size, load, attempt]);

  useEffect(() => {
    if (open) dialog.current?.showModal();
  }, [open]);

  return (
    <>
      <button
        className="media-item"
        type="button"
        ref={button}
        aria-label={'Open ' + name}
        title={name}
        onClick={() => show(true)}
      >
        <FileIcon file={file} url={url} />
        <span>{name}</span>
      </button>
      {open && (
        <dialog ref={dialog} className="media-preview" aria-label={name} onClose={() => show(false)}>
          <header>
            <strong>{name}</strong>
            <button type="button" aria-label="Close attachment" onClick={() => dialog.current?.close()}>
              <FiX />
            </button>
          </header>
          {failed ? (
            <p role="alert">
              Attachment unavailable.{' '}
              <button type="button" onClick={() => retry((n) => n + 1)}>
                Retry
              </button>
            </p>
          ) : !url ? (
            <p role="status">Loading attachment…</p>
          ) : mimeType.startsWith('image/') ? (
            <img alt={name} src={url} />
          ) : mimeType.startsWith('video/') ? (
            <video src={url} controls playsInline aria-label={name} />
          ) : (
            <audio src={url} controls aria-label={name} />
          )}
        </dialog>
      )}
    </>
  );
}
