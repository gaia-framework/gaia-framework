import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { applyUiFixtureCommand, readUiVoiceMediaProfile, writePrivateUiMetadata } from '../../subagents/support/ui/StartSubagentUiFixture.ts';

describe('Private UI fixture metadata', () => {
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'gaia-ui-metadata-test-'));
  });
  afterEach(async () => {
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
    assert(basename(directory).startsWith('gaia-ui-metadata-test-'));
    await rm(directory, { recursive: true, force: true });
  });

  it('writes disposable metadata without starting a backend when imported', async () => {
    const path = join(directory, 'metadata.json');

    await writePrivateUiMetadata(path, '{"fixture":"private"}');
    assert.equal(await readFile(path, 'utf8'), '{"fixture":"private"}');
  });

  (process.platform === 'win32' ? it.skip : it)('keeps new and pre-existing POSIX files owner-readable only', async () => {
    const path = join(directory, 'metadata.json');

    await writePrivateUiMetadata(path, '{}');
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    await chmod(path, 0o666);
    await writeFile(path, 'old');
    await writePrivateUiMetadata(path, 'new');
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    assert.equal(await readFile(path, 'utf8'), 'new');
  });
});

describe('Owned UI fixture control commands', () => {
  it('requires an unambiguous supported media profile only for Live readiness', () => {
    assert.equal(readUiVoiceMediaProfile([], false), 'legacy-ws');
    assert.equal(readUiVoiceMediaProfile(['--voice-media-profile', 'voice-ws'], true), 'voice-ws');
    assert.equal(readUiVoiceMediaProfile(['--voice-media-profile', 'legacy-ws'], true), 'legacy-ws');
    assert.throws(() => readUiVoiceMediaProfile(['--voice-media-profile', 'voice-ws'], false));
    assert.throws(() => readUiVoiceMediaProfile(['--voice-media-profile'], true));
    assert.throws(() => readUiVoiceMediaProfile(['--voice-media-profile', 'unknown'], true));
    assert.throws(() => readUiVoiceMediaProfile(['--voice-media-profile', 'voice-ws', '--voice-media-profile', 'legacy-ws'], true));
  });

  it('awaits the existing restart operation without closing and rejects unknown commands', async () => {
    let restarted = false;
    const fixture = {
      restart: async () => {
        await Promise.resolve();
        restarted = true;
      }
    };

    assert.equal(await applyUiFixtureCommand('restart', fixture), 'keep');
    assert.equal(restarted, true);
    restarted = false;
    assert.equal(await applyUiFixtureCommand('close', fixture), 'close');
    assert.equal(restarted, false);
    await assert.rejects(applyUiFixtureCommand('unexpected', fixture));
    assert.equal(restarted, false);
  });
});
