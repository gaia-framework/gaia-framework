import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { useFilePage } from './useFilePage';
import { FiChevronLeft, FiChevronRight, FiFileText, FiFolder, FiList, FiPlus } from 'react-icons/fi';

type Folder = { children: Map<string, Folder>; items: string[] };

type NewFileProps = {
  ready: boolean;
  exists: (path: string) => boolean;
  create: (path: string) => void;
};

export function NewFile({ ready, exists, create }: Readonly<NewFileProps>) {
  const [name, setName] = useState<string>();
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const editing = name !== undefined;
  const wasEditing = useRef(false);

  // Follow the user's explicit open and cancel actions, never the initial file browser render.
  useLayoutEffect(() => {
    const form = input.current?.form;
    const cancel = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.stopPropagation();
      setName(undefined);
    };
    if (editing) input.current?.focus();
    else if (wasEditing.current) trigger.current?.focus();
    wasEditing.current = editing;
    form?.addEventListener('keydown', cancel);
    return () => form?.removeEventListener('keydown', cancel);
  }, [editing]);

  if (name === undefined) {
    return (
      <button ref={trigger} type="button" disabled={!ready} onClick={() => setName('')}>
        <FiPlus /> New text file
      </button>
    );
  }
  const path = name.trim();
  const invalid = path.split('/').some((part) => ['.', '..', ''].includes(part)) || /[\\:]/.test(path);
  const validationIssue = () => {
    if (!path) return '';
    if (invalid) return 'Use a relative path such as docs/notes.md.';
    if (exists(path)) return 'This file already exists. Choose a different path.';
    return '';
  };

  const issue = validationIssue();
  return (
    <form
      className="ops new-file"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready && path && !issue) create(path);
      }}
    >
      <input
        ref={input}
        aria-label="New file path"
        aria-invalid={!!issue}
        aria-describedby={issue ? 'file-path-error' : undefined}
        placeholder="docs/notes.md"
        maxLength={511}
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      {issue && (
        <small id="file-path-error" role="alert">
          {issue}
        </small>
      )}
      <button type="submit" className="primary" disabled={!ready || !path || !!issue}>
        Create
      </button>
      <button type="button" onClick={() => setName(undefined)}>
        Cancel
      </button>
    </form>
  );
}

const folder = (): Folder => ({ children: new Map(), items: [] });

function group(paths: string[]) {
  const root = folder();
  for (const path of paths) {
    let parent = root;
    for (const name of path.split('/').slice(0, -1)) {
      if (!parent.children.has(name)) parent.children.set(name, folder());
      parent = parent.children.get(name)!;
    }
    parent.items.push(path);
  }
  return root;
}

type Props = ReturnType<typeof useFilePage> & {
  ready: boolean;
  open: (p: string) => void;
};

export function FileBrowser({
  files,
  find,
  query,
  ready,
  open,
  offset,
  loading,
  next,
  back,
  error,
  retry,
}: Props) {
  const [tree, setTree] = useState(true);
  const result = useMemo(
    () => files.filter((p) => p.toLowerCase().includes(find.toLowerCase())),
    [files, find],
  );
  const root = useMemo(() => group(result), [result]);
  const nested = tree && !find;
  function entry(path: string) {
    return (
      <button disabled={!ready || loading || !!error} title={path} key={path} onClick={() => open(path)}>
        <FiFileText />
        <span>{nested ? path.split('/').pop() : path}</span>
      </button>
    );
  }
  function render(node: Folder) {
    return (
      <>
        {Array.from(node.children, ([name, child]) => (
          <details key={name}>
            <summary>
              <FiFolder />
              {name}
            </summary>
            <div>{render(child)}</div>
          </details>
        ))}
        {node.items.map(entry)}
      </>
    );
  }
  return (
    <>
      <div className="ops file-filter">
        <input
          type="search"
          aria-label="Filter files"
          maxLength={512}
          placeholder="Search all files"
          value={find}
          onChange={(e) => query(e.target.value)}
        />
        <button disabled={!!find} title={tree ? 'List files' : 'Show folders'} onClick={() => setTree(!tree)}>
          {tree ? <FiList /> : <FiFolder />}
        </button>
      </div>
      <nav key={offset} aria-busy={loading} aria-label="Repository files" className="file-browser">
        {nested ? render(root) : result.map(entry)}
        {!result.length && !error && !loading && (
          <small>{find ? 'No matching paths' : 'No files to display'}</small>
        )}
      </nav>
      {(error || loading || back || next) && (
        <div className="ops file-pager">
          {error ? (
            <>
              <small><output>{error}</output></small>
              <button onClick={retry}>Retry</button>
            </>
          ) : (
            <>
              <button aria-label="Previous files" disabled={!back || loading} onClick={back}>
                <FiChevronLeft />
              </button>
              <small><output>
                {loading
                  ? 'Loading files…'
                  : (offset + 1).toLocaleString() + '–' + (offset + files.length).toLocaleString() + ' files'}
              </output></small>
              <button aria-label="Next files" disabled={!next || loading} onClick={next}>
                <FiChevronRight />
              </button>
            </>
          )}
        </div>
      )}
    </>
  );
}
