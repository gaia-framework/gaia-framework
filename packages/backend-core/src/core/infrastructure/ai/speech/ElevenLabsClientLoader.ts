import type { ElevenLabsClient } from '@elevenlabs/elevenlabs-js';
import { waitForSharedPromise } from '../../../../shared/runtime/waitForSharedPromise.js';

let sdkPromise: Promise<typeof import('./ElevenLabsSdk.js')> | undefined;

function loadElevenLabsSdk() {
  sdkPromise ??= import('./ElevenLabsSdk.js');
  return sdkPromise;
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
    const { ElevenLabsClient } = await loadElevenLabsSdk();
    return new ElevenLabsClient(this.options);
  }
}
