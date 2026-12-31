import { useContext, useEffect, useState } from 'react';
import type { CodeCapabilities } from '@gaia-framework/code-preview-client';
import { ServicesContext } from '../../../contexts/ServicesContext';
import { AuthContext } from '../../../contexts/AuthContext';
import { env } from '../../../config/env';
import { codeAccessMessage } from './codeAccessMessage';

export function useCodeCapabilities() {
  return useCodeAccess().caps;
}

export function useCodeAccess(enabled = true) {
  const [attempt, setAttempt] = useState(0);
  const userId = useContext(AuthContext)?.currentUser?.id;
  const service = useContext(ServicesContext)?.codeService;
  const [binding, setBinding] = useState<{
    userId: string;
    service: typeof service;
    caps: CodeCapabilities | null;
    attempt: number;
    failed?: boolean;
    message?: string;
  }>();
  useEffect(() => {
    if (!enabled || !userId || !env.CODE_PREVIEW || !service) return;
    const controller = new AbortController();
    let timer: number;
    let backoff = 3000;
    let pending = false;
    async function load() {
      if (pending || controller.signal.aborted) return;
      clearTimeout(timer);
      pending = true;
      try {
        let message: string | undefined;
        const caps = await service!.capabilities({ signal: controller.signal }, (status, reason) => {
          message = codeAccessMessage(status, reason);
        });
        if (!controller.signal.aborted) {
          backoff = 3000;
          setBinding({ userId: userId!, service, caps, attempt, message });
        }
      } catch {
        if (!controller.signal.aborted) {
          setBinding((previous) =>
            previous?.service === service &&
            previous?.userId === userId &&
            previous?.attempt === attempt &&
            previous.caps
              ? previous
              : { userId: userId!, service, caps: null, attempt, failed: true },
          );
          timer = window.setTimeout(load, backoff);
          backoff = Math.min(30000, backoff * 2);
        }
      } finally {
        pending = false;
      }
    }
    window.addEventListener('online', load);
    window.addEventListener('focus', load);
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
      window.removeEventListener('online', load);
      window.removeEventListener('focus', load);
    };
  }, [service, userId, attempt, enabled]);
  const current =
    enabled && userId &&
    service &&
    userId === binding?.userId &&
    service === binding.service &&
    attempt === binding.attempt
      ? binding
      : undefined;
  return {
    caps: current?.caps?.canReview ? current.caps : null,
    loading: Boolean(userId && env.CODE_PREVIEW && !current),
    failed: Boolean(current?.failed),
    message: current?.message,
    retry: () => setAttempt((previous) => previous + 1),
  };
}
