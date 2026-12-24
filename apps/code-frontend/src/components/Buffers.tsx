import { useCallback, useState } from 'react';
import { FiFileText, FiFolder, FiX } from 'react-icons/fi';
import { modified, type EditBuffer as Buffer } from '../drafts';

type Document = Buffer['file'];

// Never persist source, edit buffers or credentials to localStorage.
export function useBuffers() {
  const [buffers, update] = useState<Buffer[]>([]);
  const [path, select] = useState<string>();
  const current = buffers.find((b) => b.file.path === path);
  const edit = useCallback((file?: Document) => {
    if (!file) {
      update([]);
      select(undefined);
      return;
    }
    update((all) => [...all.filter((b) => b.file.path !== file.path), { file, value: file.content }]);
    select(file.path);
  }, []);
  const restore = useCallback((files: Buffer[]) => {
    update(files);
    select(files[0]?.file.path);
  }, []);
  function close(b: Buffer, force = false) {
    if (!force && modified(b) && !window.confirm('Discard unsaved changes to ' + b.file.path + '?')) return;
    update((all) => all.filter((other) => other.file.path !== b.file.path));
    if (path === b.file.path) select(undefined);
  }
  function change(value: string) {
    update((all) => all.map((b) => (b.file.path === path ? { ...b, value } : b)));
  }
  return {
    draft: current?.file,
    text: current?.value ?? '',
    edit,
    restore,
    change,
    buffers,
    select,
    close,
    current,
    dirty: buffers.some(modified),
    changed: !!current && modified(current),
  };
}

export function FileTabs({ model, busy }: { model: ReturnType<typeof useBuffers>; busy: boolean }) {
  if (!model.buffers.length) return null;
  return (
    <nav className="file-strip" aria-label="Open files">
      <button
        title="Browse repository"
        disabled={busy}
        aria-pressed={!model.current}
        onClick={() => model.select(undefined)}
      >
        <FiFolder />
      </button>
      {model.buffers.map((b) => (
        <div key={b.file.path}>
          <button
            title={b.file.path}
            disabled={busy}
            aria-pressed={model.current === b}
            onClick={() => model.select(b.file.path)}
          >
            <FiFileText />
            {b.file.path.split('/').pop()}
            {modified(b) ? ' •' : ''}
          </button>
          <button disabled={busy} title={'Close ' + b.file.path} onClick={() => model.close(b)}>
            <FiX />
          </button>
        </div>
      ))}
    </nav>
  );
}
