import type { IntegrationDownloadAction } from '../../utils/downloadIntegrationFile';
import { IntegrationDownloadLink } from './IntegrationDownloadLink';

export function IntegrationDownloadActions({ actions }: Readonly<{ actions: IntegrationDownloadAction[] }>) {
  if (!actions.length) return null;

  return (
    <div className="d-flex flex-wrap gap-2 mt-2" aria-label="Integration files">
      {actions.map(action => (
        <IntegrationDownloadLink key={`${action.provider}:${action.id}`} provider={action.provider} downloadId={action.id}>
          {action.label}
        </IntegrationDownloadLink>
      ))}
    </div>
  );
}
