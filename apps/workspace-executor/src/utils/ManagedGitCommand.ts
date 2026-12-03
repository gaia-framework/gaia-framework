import { gitHubAuthExtraHeader } from './index.js';

const AUTH_HEADER_ENV = 'GAIA_MANAGED_GIT_AUTH_HEADER';

/** Credentials are command-scoped and never appear in argv or repository configuration. */
export function managedGitArguments(repoUrl: string): string[] {
  return [
    '-c', 'credential.helper=',
    '-c', `credential.${repoUrl}.helper=`,
    '-c', 'core.askPass=',
    '-c', 'core.hooksPath=/dev/null',
    '-c', 'protocol.allow=never',
    '-c', 'protocol.https.allow=always',
    '-c', 'http.followRedirects=false',
    '-c', `http.${repoUrl}.followRedirects=false`,
    '-c', `http.${repoUrl}.sslVerify=true`,
    '-c', `http.${repoUrl}.extraheader=`,
    `--config-env=http.${repoUrl}.extraheader=${AUTH_HEADER_ENV}`,
  ];
}

/** Do not pass Run/cloud credentials, tracing, or caller-controlled Git configuration to Git. */
export function managedGitEnvironment(token: string | undefined, source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {};
  const permitted = /^(?:PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|LANG|LC_[A-Z_]+)$/i;
  for (const [key, value] of Object.entries(source)) {
    if (permitted.test(key) && value !== undefined) environment[key] = value;
  }
  return {
    ...environment,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: '',
    SSH_ASKPASS: '',
    ...(token === undefined ? {} : { [AUTH_HEADER_ENV]: gitHubAuthExtraHeader(token) }),
  };
}

export function redactManagedGitOutput(value: string, token: string): string {
  const encoded = Buffer.from(`x-access-token:${token}`).toString('base64');
  return value.replaceAll(encoded, '[REDACTED]').replaceAll(token, '[REDACTED]');
}
