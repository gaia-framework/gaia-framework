import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { AzureFileShareService } from './AzureFileShareService.js';

describe('Azure runtime downloads', () => {
  let directory: string;
  beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), 'gaia-aci-download-')); });
  afterEach(() => rm(directory, { recursive: true, force: true }));

  function setup(names: string[], directories: string[] = []) {
    const logger = { info: sinon.stub(), debug: sinon.stub(), warn: sinon.stub(), error: sinon.stub() };
    const service = new AzureFileShareService(logger, sinon.createStubInstance(ConfigService));
    const getProperties = sinon.stub().resolves({ contentLength: 3 });
    const downloadToFile = sinon.stub().callsFake(async path => writeFile(path, 'abc'));
    const getFileClient = sinon.stub().returns({ getProperties, downloadToFile });
    const getChildDirectory = sinon.stub().returns({
      listFilesAndDirectories: () => [],
    });
    const getDirectoryClient = sinon.stub().returns({
      getFileClient,
      getDirectoryClient: getChildDirectory,
      async *listFilesAndDirectories() {
        for (const name of directories) yield { kind: 'directory', name };
        for (const name of names) yield { kind: 'file', name, properties: { contentLength: 3 } };
      },
    });
    Object.assign(service, { shareServiceClient: { getShareClient: () => ({ getDirectoryClient }) } });
    return { service, getChildDirectory, getFileClient, getProperties, downloadToFile };
  }

  it('reads only the bounded notebook, and refuses an oversized notebook before transfer', async () => {
    const { service, getFileClient, downloadToFile } = setup([]);
    await assert.rejects(service.downloadNotebook('share', directory, 2), { code: 'runtime_resource_limit' });
    assert.equal(downloadToFile.called, false);
    await service.downloadNotebook('share', directory, 3);
    assert.equal(getFileClient.alwaysCalledWithExactly('executed.ipynb'), true);
    assert.equal(downloadToFile.firstCall.args[2], 3);
    assert.equal(await readFile(join(directory, 'executed.ipynb'), 'utf8'), 'abc');
  });

  for (const [limits, allowedDownloads] of [
    [{ maxFiles: 2, maxFileBytes: 2, maxTotalBytes: 6 }, 0],
    [{ maxFiles: 1, maxFileBytes: 3, maxTotalBytes: 6 }, 1],
    [{ maxFiles: 2, maxFileBytes: 3, maxTotalBytes: 5 }, 1],
  ] as const) {
    it(`checks remote output quotas before each download (${JSON.stringify(limits)})`, async () => {
      const { service, downloadToFile } = setup(['first.txt', 'second.txt']);
      await assert.rejects(service.downloadOutputs('share', directory, limits), { code: 'runtime_output_limit' });
      assert.equal(downloadToFile.callCount, allowedDownloads);
    });
  }

  it('uses the final file length and preserves an empty file without an unbounded read', async () => {
    const { service, getProperties, downloadToFile } = setup(['empty.txt']);
    getProperties.resolves({ contentLength: 0 });
    await service.downloadOutputs('share', directory, { maxFiles: 1, maxFileBytes: 2, maxTotalBytes: 2 });
    assert.equal(downloadToFile.called, false);
    assert.equal((await readFile(join(directory, 'empty.txt'))).length, 0);
  });

  it('bounds the number of directory listings even when every directory is empty', async () => {
    const names = Array.from({ length: 9 }, (_, index) => String(index));
    const { service, getChildDirectory } = setup([], names);
    await assert.rejects(service.downloadOutputs('share', directory, {
      maxFiles: 1, maxFileBytes: 2, maxTotalBytes: 2,
    }), { code: 'runtime_output_limit' });
    assert.equal(getChildDirectory.callCount, 8);
  });
});
