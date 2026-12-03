const hostEnvironmentNames = new Set([
  'PATH', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'COMSPEC', 'PATHEXT',
  'HOME', 'USER', 'LOGNAME', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA',
  'SSH_AUTH_SOCK', 'SSH_AGENT_PID', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY',
  'NO_PROXY', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
]);

export function clearDockerAcceptanceEnvironment(environment: NodeJS.ProcessEnv): void {
  for (const name of Object.keys(environment)) {
    const normalized = name.toUpperCase();

    // Docker's CLI inherits the selected daemon, context and credential locations.
    if (hostEnvironmentNames.has(normalized)
      || normalized.startsWith('DOCKER_') || normalized.startsWith('XDG_')) continue;

    delete environment[name];
  }
}
