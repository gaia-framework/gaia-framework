interface TelemetrySdk {
  start(): void | Promise<void>;
  shutdown(): Promise<void>;
}

type CreateTelemetrySdk = () => Promise<TelemetrySdk | undefined>;

export class GaiaTelemetryLifecycle {
  private sdk?: TelemetrySdk;
  private started = false;
  private initializationPromise?: Promise<void>;
  private shutdownPromise?: Promise<void>;

  async initialize(createSdk: CreateTelemetrySdk): Promise<void> {
    if (this.shutdownPromise) await this.shutdownPromise;
    if (this.initializationPromise) return this.initializationPromise;
    if (this.started) return;

    this.initializationPromise = this.start(createSdk).finally(() => {
      this.initializationPromise = undefined;
    });
    await this.initializationPromise;
  }

  async shutdown(): Promise<void> {
    this.shutdownPromise ??= this.stop().finally(() => {
      this.shutdownPromise = undefined;
    });
    await this.shutdownPromise;
  }

  private async start(createSdk: CreateTelemetrySdk): Promise<void> {
    await this.stopSdk();
    const sdk = await createSdk();
    if (!sdk) return;
    this.sdk = sdk;
    try {
      await sdk.start();
      this.started = true;
    } catch (error) {
      try {
        await this.stopSdk();
      } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], 'Telemetry startup and cleanup failed.', { cause: cleanupError });
      }
      throw error;
    }
  }

  private async stop(): Promise<void> {
    await this.initializationPromise?.catch(() => undefined);
    await this.stopSdk();
  }

  private async stopSdk(): Promise<void> {
    this.started = false;
    if (!this.sdk) return;
    await this.sdk.shutdown();
    this.sdk = undefined;
  }
}
