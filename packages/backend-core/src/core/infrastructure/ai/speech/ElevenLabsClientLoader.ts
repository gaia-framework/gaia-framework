import { access } from 'node:fs/promises';
import type { ElevenLabsClient } from '@elevenlabs/elevenlabs-js';
import { waitForSharedPromise } from '../../../../shared/runtime/waitForSharedPromise.js';

let sdkPromise: Promise<typeof import('./ElevenLabsSdk.js')> | undefined;

async function loadElevenLabsSdk(): Promise<typeof import('./ElevenLabsSdk.js')> {
  // A separate output survives tsc and watch rebuilds. Source-only test runs
  // can still use the installed SDK when no generated artifact exists.
  const bundle = new URL('./ElevenLabsSdk.bundle.js', import.meta.url);
  const built = await access(bundle).then(() => true, () => false);
  return built ? import(bundle.href) : import('./ElevenLabsSdk.js');
}

export class ElevenLabsClientLoader {
  private clientPromise?: Promise<ElevenLabsClient>;

  constructor(private readonly options: ConstructorParameters<typeof ElevenLabsClient>[0]) {}

  async getClient(abortSignal?: AbortSignal): Promise<ElevenLabsClient> {
    abortSignal?.throwIfAborted();
    this.clientPromise ??= this.createClient();
    const client = await waitForSharedPromise(this.clientPromise, abortSignal);

    abortSignal?.throwIfAborted();

    return client;
  }

  protected async createClient(): Promise<ElevenLabsClient> {
    sdkPromise ??= loadElevenLabsSdk();
    const { ElevenLabsClient } = await sdkPromise;
    return new ElevenLabsClient(this.options);
  }
}
