import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useServices } from '../../hooks/useServices';
import { readIntegrationDownload, saveIntegrationDownload } from '../../utils/downloadIntegrationFile';

type DownloadLinkProps = { downloadId: string; children: ReactNode };

export function IntegrationDownloadLink({ provider, downloadId, children }: DownloadLinkProps & { provider: 'google' | 'microsoft' }) {
  const { integrationsService } = useServices();
  const request = useRef<AbortController | undefined>(undefined);
  const release = useRef<(() => void) | undefined>(undefined);
  const identity = `${provider}:${downloadId}`;
  const [state, setState] = useState<{ identity: string; loading: boolean; failed?: boolean }>();

  const loading = state?.identity === identity && state.loading;
  const failed = state?.identity === identity && state.failed;

  useEffect(() => () => {
    request.current?.abort();
    request.current = undefined;
    release.current?.();
    release.current = undefined;
  }, [provider, downloadId]);

  const download = async () => {
    if (request.current) return;

    const controller = new AbortController();
    request.current = controller;
    setState({ identity, loading: true });

    try {
      const response = provider === 'google'
        ? await integrationsService.downloadGoogleFile(downloadId, controller.signal)
        : await integrationsService.downloadMicrosoftFile(downloadId, controller.signal);
      const file = await readIntegrationDownload(response, controller.signal, `${provider}-download.bin`);
      controller.signal.throwIfAborted();
      if (request.current !== controller) return;

      release.current?.();
      release.current = saveIntegrationDownload(file.blob, file.fileName);
    } catch {
      if (request.current === controller && !controller.signal.aborted) {
        setState({ identity, loading: false, failed: true });
      }
    } finally {
      if (request.current === controller) {
        request.current = undefined;
        setState(current => current?.identity === identity ? { ...current, loading: false } : current);
      }
    }
  };

  const cancel = () => {
    request.current?.abort();
    request.current = undefined;
    setState({ identity, loading: false });
  };

  return (
    <span>
      <button
        type="button"
        className="btn btn-link p-0 align-baseline"
        disabled={loading}
        onClick={() => void download()}
      >
        {children}
      </button>

      {loading && (
        <>
          {' '}<span role="status">Downloading…</span>{' '}
          <button type="button" className="btn btn-link p-0 align-baseline" onClick={cancel}>
            Cancel download
          </button>
        </>
      )}

      {failed && (
        <span role="alert">
          {' '}Download unavailable or expired. Retry or ask GAIA for a new link and check your {provider === 'google' ? 'Google' : 'Microsoft'} connection.
        </span>
      )}
    </span>
  );
}
