import { useEffect, useId, useRef, useState } from 'react';
import { FiFolder, FiX } from 'react-icons/fi';
import { scriptAllowed } from './debugger';

type Page = { files: string[]; next?: string };
export type FindFiles = (query: string, cursor?: string, signal?: AbortSignal) => Promise<Page>;

export function DebugFilePicker({
  label,
  find,
  extensions,
  choose,
  disabled,
}: Readonly<{
  label: string;
  find: FindFiles;
  extensions: readonly string[];
  choose: (path: string) => void;
  disabled: boolean;
}>) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [query, setQuery] = useState<string>();
  const [cursor, setCursor] = useState<string>();
  const [result, setResult] = useState<Page>();
  const [failed, setFailed] = useState(false);

  // A terminal poll can re-render the parent. Only a search change should
  // cancel the outstanding request and clear the list.
  useEffect(() => {
    if (query === undefined || disabled) return;
    const controller = new AbortController();
    const timer = setTimeout(
      async () => {
        try {
          const page = await find(query.trim(), cursor, controller.signal);
          if (!controller.signal.aborted) setResult(page);
        } catch {
          if (!controller.signal.aborted) setFailed(true);
        }
      },
      query && !cursor ? 180 : 0,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, cursor, find, disabled]);

  function load(value?: string, next?: string) {
    setQuery(value);
    setCursor(next);
    setResult(undefined);
    setFailed(false);
  }

  const files = result?.files.filter((file) => scriptAllowed(extensions, file));
  const fileList = () => {
    if (disabled) {
      return (
        <p role="alert">The snapshot is unavailable. Reopen the shell.</p>
      );
    }
    if (failed) {
      return (
        <p role="alert">Could not load files. Try a different search or refresh the shell.</p>
      );
    }
    if (!files) {
      return (
        <p><output>Searching…</output></p>
      );
    }
    return (
      <>
        <div className="debug-matches" key={cursor ?? ''}>
          {!files.length && <p><output>No matching files on this page.</output></p>}
          {files.map((file) => (
            <button
              type="button"
              key={file}
              onClick={() => {
                choose(file);
                dialog.current?.close();
              }}
            >
              {file}
            </button>
          ))}
        </div>
        <div className="ops">
          {cursor && (
            <button type="button" onClick={() => load(query)}>
              First page
            </button>
          )}
          {result?.next && (
            <button type="button" onClick={() => load(query, result.next)}>
              Next page
            </button>
          )}
        </div>
      </>
    );
  };

  return (
    <>
      <button
        type="button"
        aria-label={label}
        title={label}
        disabled={disabled}
        onClick={() => {
          load('');
          dialog.current?.showModal();
          dialog.current?.querySelector('input')?.focus();
        }}
      >
        <FiFolder />
      </button>
      <dialog className="debug-picker" ref={dialog} aria-labelledby={heading} onClose={() => load()}>
        <div className="debug-heading">
          <strong id={heading}>{label}</strong>
          <button type="button" aria-label="Close file picker" onClick={() => dialog.current?.close()}>
            <FiX />
          </button>
        </div>
        <input
          type="search"
          aria-label="Filter repository files"
          placeholder="Search by file name or path"
          maxLength={128}
          value={query ?? ''}
          onChange={(e) => load(e.target.value)}
        />
        {fileList()}
      </dialog>
    </>
  );
}
