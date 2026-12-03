import { injectable } from 'inversify';

/** Root composition installs endpoints; Core never launches a process or imports native modules. */
@injectable()
export class VoiceMediaWorkerDirectory {
  private endpoints: string[] = [];
  private secret = '';
  private cursor = 0;
  private readonly unavailable = new Set<string>();

  configure(endpoints: string[], secret: string): void {
    this.endpoints = [...endpoints];
    this.secret = secret;
    this.unavailable.clear();
  }

  setAvailable(endpoint: string, available: boolean): void {
    if (!this.endpoints.includes(endpoint))
      return;
    if (available)
      this.unavailable.delete(endpoint); else
      this.unavailable.add(endpoint);
  }

  clear(): void {
    this.endpoints = [];
    this.secret = '';
    this.unavailable.clear();
  }

  get available(): boolean {
    return this.endpoints.some(endpoint => !this.unavailable.has(endpoint));
  }

  select(): { endpoint: string; secret: string } {
    const ready = this.endpoints.filter(endpoint => !this.unavailable.has(endpoint));

    if (!ready.length)
      throw new Error('GPT-Live media worker is not ready');

    return { endpoint: ready[this.cursor++ % ready.length], secret: this.secret };
  }
}
