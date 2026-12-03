import { Tooltip } from '@mui/material';
import { config } from '../../config/config';
import { getAdminEnvironment } from '../../utils/adminEnvironment';

export default function AdminEnvironmentIndicator() {
  const { host, label } = getAdminEnvironment(config.environment, config.apiBaseUrl);
  return <Tooltip title={`Connected API: ${host}. Environment label is deployment configuration.`}>
    <span className="admin-environment" data-environment={label.toLowerCase()} tabIndex={0} aria-label={`Environment: ${label}. Connected API: ${host}`}>
      <span className="admin-environment__dot" aria-hidden="true" />{label}
    </span>
  </Tooltip>;
}
