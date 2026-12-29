import { useEffect, useRef, useState } from 'react';
import { FiFilm, FiImage, FiMusic, FiPlus, FiX } from 'react-icons/fi';
import type { CodeAttachment, CodeClient } from '@gaia-framework/code-preview-client';
import type { useAttachments } from './useAttachments';
import { download } from './transfer';
import { MediaPreview } from './MediaPreview';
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

export function FilePicker({ draft, busy }: Readonly<{ draft: Draft; busy: boolean }>) {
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

function DraftItem({ item, draft, busy }: Readonly<{ item: Draft['files'][number]; draft: Draft; busy: boolean }>) {
  const [open, setOpen] = useState(false);
  const url = useUrl(item.kind === 'image' || open ? item.file : undefined);

  return (
    <div className="media-item">
      <button
        type="button"
        className="preview-draft"
        aria-label={'Preview ' + item.info.name}
        title={item.info.name}
        onClick={() => setOpen(true)}
      >
        <FileIcon file={item.info} url={url} />
        <span>{item.info.name}</span>
      </button>
      <button
        type="button"
        disabled={busy}
        aria-label={'Remove ' + item.info.name}
        onClick={() => draft.remove(item.info.id)}
      >
        <FiX />
      </button>
      {open && <MediaPreview file={item.info} url={url} close={() => setOpen(false)} />}
    </div>
  );
}

export function DraftFiles({ draft, busy }: Readonly<{ draft: Draft; busy: boolean }>) {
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
  const [blob, setBlob] = useState<Blob>();
  const [visible, setVisible] = useState(false);
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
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
          else setFailed(true);
        });
    }
    setFailed(false);
    read(0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [api, session, id, name, mimeType, size, load, attempt]);

  return (
    <>
      <button
        className="media-item"
        type="button"
        ref={button}
        aria-label={'Open ' + name}
        title={name}
        onClick={() => setOpen(true)}
      >
        <FileIcon file={file} url={url} />
        <span>{name}</span>
      </button>
      {open && (
        <MediaPreview
          file={file}
          url={url}
          close={() => setOpen(false)}
          retry={failed ? () => setAttempt(n => n + 1) : undefined}
        />
      )}
    </>
  );
}
