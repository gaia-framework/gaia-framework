import { useCallback, useState } from 'react';
import { modified, type EditBuffer } from '../../state/drafts';
import { previewKind, type FileMode } from '../../preview/links';

type Document = EditBuffer['file'];
export interface DocumentPosition {
  top: number;
  source?: { anchor: number; head: number; top: number; left: number };
}

type Buffer = EditBuffer & { mode?: FileMode; position: DocumentPosition };

function defaultMode(file: Document): FileMode {
  return file.revision !== 'new' && previewKind(file.path) ? 'preview' : 'source';
}

// Only user-approved recovery data leaves memory. View choices are local to this task.
export function useBuffers() {
  const [buffers, setBuffers] = useState<Buffer[]>([]);
  const [path, setPath] = useState<string>();
  const current = buffers.find((b) => b.file.path === path);
  const edit = useCallback((file?: Document) => {
    if (!file) {
      setBuffers([]);
      setPath(undefined);
      return;
    }
    setBuffers((all) => {
      const existing = all.find((b) => b.file.path === file.path);
      if (!existing)
        return [...all, { file, value: file.content, mode: defaultMode(file), position: { top: 0 } }];
      return all.map((b) => (b === existing ? { ...b, file, value: file.content } : b));
    });
    setPath(file.path);
  }, []);
  const restore = useCallback((files: EditBuffer[]) => {
    setBuffers(files.map((item) => ({ ...item, mode: 'source', position: { top: 0 } })));
    setPath(files[0]?.file.path);
  }, []);
  function close(b: Buffer, force = false) {
    if (!force && modified(b) && !window.confirm('Discard unsaved changes to ' + b.file.path + '?')) return;
    const index = buffers.indexOf(b);
    const rest = buffers.filter((other) => other !== b);
    setBuffers(rest);
    if (path === b.file.path) setPath((rest[index] ?? rest.at(-1))?.file.path);
  }
  function change(value: string) {
    setBuffers((all) => all.map((b) => (b.file.path === path ? { ...b, value } : b)));
  }
  function view(mode: FileMode, file = path) {
    setBuffers((all) => all.map((b) => (b.file.path === file ? { ...b, mode } : b)));
  }
  return {
    draft: current?.file,
    text: current?.value ?? '',
    edit,
    restore,
    change,
    buffers,
    select: setPath,
    close,
    current,
    dirty: buffers.some(modified),
    changed: !!current && modified(current),
    mode: current?.mode ?? 'source',
    view,
  };
}

export type FileModel = ReturnType<typeof useBuffers>;
