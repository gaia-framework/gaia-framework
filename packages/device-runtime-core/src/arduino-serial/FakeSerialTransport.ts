import type { ArduinoSerialTransport } from "./ArduinoSerialTransport.js";

export class FakeSerialTransport implements ArduinoSerialTransport {
  readonly writes: string[] = [];
  opened = false;
  closed = false;
  private readonly lineListeners: Array<(line: string) => void> = [];
  private readonly errorListeners: Array<(error: Error) => void> = [];
  private readonly responder?: (line: string, transport: FakeSerialTransport) => void;

  constructor(responder?: (line: string, transport: FakeSerialTransport) => void) {
    this.responder = responder;
  }

  async open(): Promise<void> {
    this.opened = true;
    this.closed = false;
  }

  async write(line: string): Promise<void> {
    this.writes.push(line);
    this.responder?.(line, this);
  }

  async close(): Promise<void> {
    this.closed = true;
  }

  onLine(listener: (line: string) => void): void {
    this.lineListeners.push(listener);
  }

  onError(listener: (error: Error) => void): void {
    this.errorListeners.push(listener);
  }

  emitLine(line: string | object): void {
    const text = typeof line === "string" ? line : JSON.stringify(line);
    this.lineListeners.forEach(listener => listener(text));
  }

  emitError(error: Error): void {
    this.errorListeners.forEach(listener => listener(error));
  }
}
