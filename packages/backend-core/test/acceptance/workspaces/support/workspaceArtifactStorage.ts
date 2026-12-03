import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { BlobServiceClient, StorageSharedKeyCredential } from '@azure/storage-blob';

const azuriteAccountName = 'devstoreaccount1';
const azuriteAccountKey = 'Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw==';

export interface WorkspaceArtifactStorage {
  provider: string;
  environment: Record<string, string>;
  deliveryOrigin: string | undefined;
  prepare(): Promise<void>;
  verifyStoredBytes(signedUrl: string, expected: Buffer, expectedObjectCount?: number): Promise<void>;
  cleanup(): Promise<void>;
}

export function createWorkspaceArtifactStorage(
  directory: string,
  signingKey: string,
  provider = process.env.GAIA_WORKSPACE_ACCEPTANCE_STORAGE ?? 'filesystem',
): WorkspaceArtifactStorage {
  assert(['filesystem', 'azurite', 'azure'].includes(provider),
    'GAIA_WORKSPACE_ACCEPTANCE_STORAGE must be filesystem, azurite or azure');

  if (provider === 'filesystem') {
    return {
      provider,
      environment: {
        BLOB_STORAGE_ENABLED: 'true', BLOB_STORAGE_PROVIDER: 'filesystem',
        BLOB_STORAGE_FILESYSTEM_ROOT: join(directory, 'blobs'), BLOB_STORAGE_DELIVERY_SIGNING_KEY: signingKey,
      },
      deliveryOrigin: undefined,
      prepare: async () => {},
      verifyStoredBytes: async (_signedUrl: string, _expected: Buffer) => {},
      cleanup: async () => {},
    };
  }

  const accountName = provider === 'azurite' ? azuriteAccountName : required('GAIA_TEST_AZURE_ACCOUNT_NAME');
  const accountKey = provider === 'azurite' ? azuriteAccountKey : required('GAIA_TEST_AZURE_ACCOUNT_KEY');
  const endpoint = provider === 'azurite'
    ? required('GAIA_TEST_AZURITE_BLOB_ENDPOINT')
    : `https://${accountName}.blob.core.windows.net`;
  const url = new URL(endpoint);
  if (provider === 'azurite') {
    assert.equal(url.protocol, 'http:');
    assert(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname), 'Use a task-owned local Azurite instance');
    assert.equal(url.pathname.replace(/\/$/, ''), `/${azuriteAccountName}`);
  }

  const containerName = `gaia-workspace-${randomUUID()}`;
  const container = new BlobServiceClient(endpoint, new StorageSharedKeyCredential(accountName, accountKey))
    .getContainerClient(containerName);
  let created = false;

  return {
    provider,
    environment: {
      BLOB_STORAGE_ENABLED: 'true', BLOB_STORAGE_PROVIDER: 'azure', BLOB_STORAGE_BUCKET_NAME: containerName,
      AZURE_STORAGE_MODE: provider === 'azurite' ? 'azurite' : 'cloud',
      ...(provider === 'azure' ? { AZURE_STORAGE_ACCOUNT_NAME: accountName, AZURE_STORAGE_ACCOUNT_KEY: accountKey } : {}),
      AZURITE_BLOB_ENDPOINT: endpoint, AZURITE_PUBLIC_BLOB_ENDPOINT: endpoint,
    },
    deliveryOrigin: url.origin,
    async prepare() {
      // create(), rather than createIfNotExists(), establishes exclusive fixture ownership.
      await container.create();
      created = true;
      assert.equal(await container.exists(), true);
    },
    async verifyStoredBytes(signedUrl: string, expected: Buffer, expectedObjectCount = 1) {
      const published = [];
      for await (const blob of container.listBlobsFlat()) published.push(blob);
      assert.equal(published.length, expectedObjectCount, 'Unexpected independently stored workspace artifact count');
      const blob = published.map(item => container.getBlobClient(item.name))
        .find(item => new URL(item.url).pathname === new URL(signedUrl).pathname);
      assert(blob, 'The published URL must identify an artifact in the task-owned container');
      assert.equal((await blob.getProperties()).contentLength, expected.length);
      assert.deepEqual(await blob.downloadToBuffer(), expected, 'Stored artifact bytes differ');
    },
    async cleanup() {
      if (!created) return;
      await container.delete();
      assert.equal(await container.exists(), false, 'Task-owned artifact container cleanup failed');
    },
  };
}

function required(name: string): string {
  const value = process.env[name]?.trim();
  assert(value, `Set ${name} to run workspace artifact storage acceptance`);
  return value;
}
