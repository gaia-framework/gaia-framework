import type { CodeClient, CodeWorkflow } from '../CodeClient';

/** Poll the active workflow only while its panel can display updates. */
export function watchWorkflow(
  api: Pick<CodeClient, 'workflow'>,
  receive: (workflow?: CodeWorkflow) => void,
  failed: () => void,
  page: Pick<Document, 'hidden' | 'addEventListener' | 'removeEventListener'> = document,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: AbortController | undefined;

  function pause() {
    clearTimeout(timer);
    pending?.abort();
    pending = undefined;
  }

  async function load() {
    const request = new AbortController();
    pending = request;
    try {
      const { workflow } = await api.workflow(undefined, request.signal);
      if (pending !== request) return;
      receive(workflow);
      if (workflow?.state === 'running' && pending === request) timer = setTimeout(load, 4000);
    } catch {
      if (pending === request) failed();
    } finally {
      if (pending === request) pending = undefined;
    }
  }

  function refresh() {
    pause();
    if (!page.hidden) void load();
  }

  page.addEventListener('visibilitychange', refresh);
  refresh();
  return () => {
    page.removeEventListener('visibilitychange', refresh);
    pause();
  };
}
