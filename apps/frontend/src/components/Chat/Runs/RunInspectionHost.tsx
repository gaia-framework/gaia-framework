import { createContext, useContext, useMemo, useRef, useState, type PropsWithChildren } from 'react';
import { RunInspector } from './RunInspector';

function useInspectionDialog() {
  const [runId, inspect] = useState<string>();
  const trigger = useRef<HTMLButtonElement>(null);
  const controls = useMemo(() => ({ runId, inspect, trigger }), [runId]);

  function close() {
    const replacement = trigger.current;
    inspect(undefined);
    // MUI can restore the original launcher only if it is still mounted.
    queueMicrotask(() => {
      if (document.activeElement === document.body) replacement?.focus({ preventScroll: true });
    });
  }

  const dialog = runId && <RunInspector key={runId} runId={runId} onClose={close} />;
  return { controls, dialog };
}

const InspectRun = createContext<ReturnType<typeof useInspectionDialog>['controls'] | undefined>(undefined);

// A streaming row may move or become a saved answer while its inspector is open.
export function RunInspectionHost({ children }: PropsWithChildren) {
  const { controls, dialog } = useInspectionDialog();

  return <InspectRun.Provider value={controls}>{children}{dialog}</InspectRun.Provider>;
}

export function useRunInspection(id?: string) {
  const host = useContext(InspectRun);
  const local = useInspectionDialog();
  const { inspect, trigger, runId } = host ?? local.controls;

  return { inspect, trigger: id && id === runId ? trigger : undefined, dialog: local.dialog };
}
