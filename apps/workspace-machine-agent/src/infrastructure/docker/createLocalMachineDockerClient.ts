import Docker from 'dockerode';

/** The agent must manage the same Linux host whose retained mount it verifies. */
export function createLocalMachineDockerClient(): Docker {
  if (process.platform !== 'linux') throw new Error('Machine Docker management requires Linux');
  const variables = ['DOCKER_HOST', 'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH', 'DOCKER_CONTEXT', 'DOCKER_PATH_PREFIX', 'DOCKER_CLIENT_TIMEOUT'];
  if (variables.some(name => Boolean(process.env[name]))) throw new Error('Agent service must unset ambient Docker configuration');
  return new Docker({ socketPath: '/var/run/docker.sock', protocol: 'http' });
}
