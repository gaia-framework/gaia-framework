interface ConnectionSettings {
  address: string;
  namespace: string;
  tls: boolean;
  apiKey?: string | null;
  certificateFile?: string | null;
  privateKeyFile?: string | null;
}

export type WorkflowProfileUsage = 'admission' | 'connection';

export function checkWorkflowConnection(
  id: string,
  settings: ConnectionSettings,
  usage: WorkflowProfileUsage,
  issue: (field: string, message: string) => void,
) {
  if (!settings.address.trim()) issue('address', 'An enabled Temporal profile requires an address');
  if (!settings.namespace.trim()) issue('namespace', 'An enabled Temporal profile requires a namespace');
  if (!settings.tls && (settings.apiKey || settings.certificateFile || id === 'temporal-cloud'))
    issue('tls', 'Temporal credentials and Cloud connections require TLS');
  if (settings.certificateFile && !settings.privateKeyFile)
    issue('privateKeyFile', 'A client certificate requires its private key file');
  if (settings.privateKeyFile && !settings.certificateFile)
    issue('certificateFile', 'A private key requires its client certificate file');
  if (usage === 'connection' && id === 'temporal-cloud' && !settings.apiKey && !settings.certificateFile)
    issue('apiKey', 'Temporal Cloud requires an API key or a client certificate');
}
