import { useContext, useEffect, useState } from 'react';
import type { CodeCapabilities } from '@gaia-framework/code-preview-client';
import { ServicesContext } from '../../contexts/ServicesContext';
import { AuthContext } from '../../contexts/AuthContext';
import { env } from '../../config/env';

export function useCodeCapabilities() {
  const userId = useContext(AuthContext)?.currentUser?.id;
  const service = useContext(ServicesContext)?.codeService;
  const [binding, setBinding] = useState<{
    userId: string;
    service: typeof service;
    caps: CodeCapabilities | null;
  }>();
  useEffect(() => {
    if (!userId || !env.CODE_PREVIEW || !service) return;
    const controller = new AbortController();
    let timer: number;
    let backoff = 3000;
    let pending = false;
    async function load() {
      if (pending || controller.signal.aborted) return;
      clearTimeout(timer);
      pending = true;
      try {
        const caps = await service!.capabilities({ signal: controller.signal });
        if (!controller.signal.aborted) setBinding({ userId: userId!, service, caps });
      } catch {
        if (!controller.signal.aborted) {
          timer = window.setTimeout(load, backoff);
          backoff = Math.min(30000, backoff * 2);
        }
      } finally {
        pending = false;
      }
    }
    window.addEventListener('online', load);
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
      window.removeEventListener('online', load);
    };
  }, [service, userId]);
  return userId &&
    userId === binding?.userId &&
    service &&
    service === binding.service &&
    binding.caps?.canReview
    ? binding.caps
    : null;
}
