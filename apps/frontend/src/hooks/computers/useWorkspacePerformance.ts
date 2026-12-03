import { useEffect, useState } from 'react';
import type { WorkspaceGuiClient, WorkspaceGuiView } from '@gaia-framework/browser-sdk';

type Reading = Awaited<ReturnType<WorkspaceGuiClient['performance']>>;

export function useWorkspacePerformance(client: Partial<Pick<WorkspaceGuiClient, 'performance'>>, workspaceId: string,
  view: WorkspaceGuiView | undefined, visible: boolean, expanded: boolean) {
  const [reading, setReading] = useState<{ client: typeof client; scope: string; value: Reading }>();
  const id = view?.viewId, generation = view?.generation, parent = view?.parentRunId;
  const scope = JSON.stringify([workspaceId, id, generation, parent]);
  useEffect(() => {
    if (!visible || !client.performance || !id || !generation || !parent) return;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const value = await client.performance!(workspaceId, { viewId: id, generation, parentRunId: parent }, { signal: abort.signal });
        if (!abort.signal.aborted) setReading({ client, scope, value });
      } catch { if (!abort.signal.aborted) setReading(undefined); }
      if (!abort.signal.aborted) timer = setTimeout(() => void poll(), expanded ? 5000 : 15000);
    };
    void poll();
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [client, workspaceId, id, generation, parent, scope, expanded, visible]);

  return visible && reading?.client === client && reading.scope === scope ? reading.value : undefined;
}
