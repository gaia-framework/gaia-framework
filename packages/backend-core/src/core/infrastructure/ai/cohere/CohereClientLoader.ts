import { waitForSharedPromise } from '../../../../shared/runtime/waitForSharedPromise.js';

let sdkPromise: Promise<typeof import('cohere-ai')> | undefined;

function loadCohereSdk() {
  sdkPromise ??= import('cohere-ai');
  return sdkPromise;
}

export class CohereClientLoader<T> {
  private clientPromise?: Promise<T>;

  constructor(private readonly create: (sdk: typeof import('cohere-ai')) => T) {}

  async getClient(abortSignal?: AbortSignal): Promise<T> {
    abortSignal?.throwIfAborted();
    this.clientPromise ??= this.createClient();
    const client = await waitForSharedPromise(this.clientPromise, abortSignal);
    abortSignal?.throwIfAborted();
    return client;
  }

  protected async createClient(): Promise<T> {
    return this.create(await loadCohereSdk());
  }
}
