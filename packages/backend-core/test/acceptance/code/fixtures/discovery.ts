import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { startLocalAgent } from '../../../../../local-agent/dist/index.js';
import type { LocalAgentToolService } from '../../../../src/core/infrastructure/ai/tools/implementations/localagent/LocalAgentToolService.js';

export async function discover(
  base: string,
  login: Response,
  directory: string,
  owner: string,
  sessionId: string,
  service: LocalAgentToolService,
) {
  const cookie = login.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .find((value) => value.startsWith('gaia_access=') || value.startsWith('__Host-gaia_access='));
  assert(cookie);
  const rootDir = join(directory, 'paired-calendar');
  await mkdir(rootDir);
  await promisify(execFile)('git', ['init', '-q', '-b', 'develop', rootDir], { windowsHide: true });
  await writeFile(join(rootDir, 'README.md'), 'Calendar');
  let registered: string | undefined;
  const agent = await startLocalAgent({
    sessionId,
    backendApiUrl: base + '/api/v1',
    backendWsUrl: base.replace(/^http/, 'ws') + '/local-agent',
    apiAccessKey: decodeURIComponent(cookie.slice(cookie.indexOf('=') + 1)),
    rootDir,
    allowedRoots: [rootDir],
    permissions: { read: true, write: false, shell: false, gui: false },
    supportedActions: [
      'local_agent_list_files',
      'local_agent_read_file',
      'local_agent_get_current_working_directory',
    ],
    deviceName: 'Disposable Calendar',
    deviceKind: 'acceptance',
    onDeviceRegistered: (id) => {
      registered = id;
      return Promise.resolve();
    },
  });
  try {
    for (let i = 0; !registered && i < 100; i++) await delay(100);
    assert(registered);
    const deviceId = registered;
    const cwd = await service.getCurrentWorkingDirectory(owner, deviceId);
    assert.equal(resolve(cwd), resolve(rootDir));
    assert((await service.listFiles({ path: '.', deviceId }, owner)).includes('README.md'));
    assert.equal(await service.readFile({ path: 'README.md', deviceId }, owner), 'Calendar');
    await assert.rejects(service.writeFile({ path: 'denied.txt', content: 'unreachable', deviceId }, owner));
    assert(!(await readdir(rootDir)).includes('denied.txt'));
    console.info('Paired checkout read, write denied');
  } finally {
    agent.stop();
  }
}
