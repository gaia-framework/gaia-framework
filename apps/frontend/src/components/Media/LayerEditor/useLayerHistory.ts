import { useCallback, useRef, useState } from 'react';
import type { Edits } from './layerDocument';

const limit = 40;

export function useLayerHistory() {
  const [edits, setEdits] = useState<Edits>({});
  const [saved, setSaved] = useState(edits);
  const [past, setPast] = useState<Edits[]>([]);
  const [future, setFuture] = useState<Edits[]>([]);
  const field = useRef<string | undefined>(undefined);

  function endFieldEdit() {
    field.current = undefined;
  }

  const restore = useCallback((initial: Edits) => {
    endFieldEdit();
    setEdits(initial);
    setSaved(initial);
    setPast([]);
    setFuture([]);
  }, []);

  // One undo step for an uninterrupted field edit or color-picker gesture.
  function commitEdit(next: Edits, key?: string) {
    if (next === edits) return;
    if (!key || field.current !== key) {
      setPast(previous => [...previous.slice(1 - limit), edits]);
    }
    field.current = key;
    setFuture([]);
    setEdits(next);
  }

  function undo() {
    const previous = past.at(-1);
    if (!previous) return;

    endFieldEdit();
    setFuture([edits, ...future]);
    setEdits(previous);
    setPast(past.slice(0, -1));
  }

  function redo() {
    if (!future.length) return;

    endFieldEdit();
    setPast([...past, edits]);
    setEdits(future[0]);
    setFuture(future.slice(1));
  }

  function markSaved(snapshot: Edits) {
    endFieldEdit();
    setSaved(snapshot);
  }

  return {
    edits, dirty: edits !== saved, canUndo: past.length > 0, canRedo: future.length > 0,
    restore, markSaved, commitEdit, endFieldEdit, undo, redo,
  };
}
