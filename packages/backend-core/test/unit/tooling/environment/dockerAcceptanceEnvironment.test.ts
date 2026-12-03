import assert from 'node:assert/strict';
import { describe, it } from 'mocha';
import { clearDockerAcceptanceEnvironment } from '../../../acceptance/support/dockerAcceptanceEnvironment.ts';

describe('Docker acceptance environment isolation', () => {
  const scenarios: Array<{ name: string; retained: NodeJS.ProcessEnv }> = [
    {
      name: 'rootless Linux socket and home directories',
      retained: {
        HOME: '/home/gaia', USER: 'gaia', PATH: '/usr/bin',
        XDG_RUNTIME_DIR: '/run/user/1000', XDG_CONFIG_HOME: '/home/gaia/.config',
        DOCKER_HOST: 'unix:///run/user/1000/docker.sock',
      },
    },
    {
      name: 'remote TLS daemon and client certificates',
      retained: {
        DOCKER_HOST: 'tcp://docker.example.test:2376', DOCKER_TLS_VERIFY: '1',
        DOCKER_CERT_PATH: '/home/gaia/docker-certs', DOCKER_API_VERSION: '1.47',
        SSL_CERT_FILE: '/etc/ssl/custom-ca.pem',
      },
    },
    {
      name: 'custom SSH context, credentials and proxy settings',
      retained: {
        HOME: '/home/gaia', DOCKER_CONTEXT: 'candidate', DOCKER_CONFIG: '/tmp/gaia-docker',
        SSH_AUTH_SOCK: '/run/user/1000/ssh-agent.sock', SSH_AGENT_PID: '1234',
        HTTPS_PROXY: 'http://proxy.example.test:8080', no_proxy: 'localhost,127.0.0.1',
      },
    },
    {
      name: 'Windows process and user paths',
      retained: {
        Path: 'C:\\Windows\\System32', SystemRoot: 'C:\\Windows',
        USERPROFILE: 'C:\\Users\\gaia', LOCALAPPDATA: 'C:\\Users\\gaia\\AppData\\Local',
        TEMP: 'C:\\Users\\gaia\\AppData\\Local\\Temp',
        DOCKER_HOST: 'npipe:////./pipe/dockerDesktopLinuxEngine',
      },
    },
  ];

  for (const scenario of scenarios) {
    it(`preserves ${scenario.name} while removing application configuration`, () => {
      const environment: NodeJS.ProcessEnv = {
        ...scenario.retained,
        DATABASE_URL: 'postgres://retained.example.test/production',
        OPENAI_API_KEY: 'must-not-be-used', PORT: '3001', NODE_ENV: 'production',
        GAIA_CONFIG: '{"runtimeExecutor":{"mode":"aci"}}',
        GAIA_CONFIG_runtimeExecutor_docker_images_node: 'unrelated-image',
      };

      clearDockerAcceptanceEnvironment(environment);

      assert.deepEqual(environment, scenario.retained);
    });
  }
});
