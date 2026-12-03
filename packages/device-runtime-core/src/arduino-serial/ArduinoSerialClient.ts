import type { DeviceEventInput } from "@gaia-framework/local-agent";
import type { ArduinoSerialTransport } from "./ArduinoSerialTransport.js";
import {
  parseArduinoLine,
  sanitizeSerialError,
  serializeArduinoMessage,
  type ArduinoCommandResult,
  type ArduinoEvent,
  type ArduinoHello,
} from "./ArduinoSerialProtocol.js";

export interface ArduinoSerialClientOptions {
  transport: ArduinoSerialTransport;
  commandTimeoutMs?: number;
  connectTimeoutMs?: number;
}

export class ArduinoSerialClient {
  private readonly transport: ArduinoSerialTransport;
  private readonly commandTimeoutMs: number;
  private readonly connectTimeoutMs: number;
  private nextCommandId = 1;
  private hello?: ArduinoHello;
  private disposed = false;
  private readonly pendingCommands = new Map<string, PendingCommand>();
  private readonly helloWaiters: Array<(hello: ArduinoHello) => void> = [];
  private readonly eventListeners: Array<(event: DeviceEventInput) => void> = [];

  constructor(options: ArduinoSerialClientOptions) {
    this.transport = options.transport;
    this.commandTimeoutMs = options.commandTimeoutMs ?? 5_000;
    this.connectTimeoutMs = options.connectTimeoutMs ?? 5_000;
    this.transport.onLine(line => this.handleLine(line));
    this.transport.onError(error => this.failAllPending(`Arduino serial transport error: ${error.message}`));
  }

  async connect(): Promise<ArduinoHello> {
    await this.transport.open();
    const helloPromise = this.waitForHello();
    await this.transport.write(serializeArduinoMessage({ type: "hello" }));
    return await withTimeout(helloPromise, this.connectTimeoutMs, "Timed out waiting for Arduino hello");
  }

  getHello(): ArduinoHello {
    if (!this.hello) {
      throw new Error("Arduino runtime has not received a hello descriptor");
    }
    return this.hello;
  }

  onDeviceEvent(listener: (event: DeviceEventInput) => void): void {
    this.eventListeners.push(listener);
  }

  async sendCommand(action: string, payload: unknown): Promise<unknown> {
    if (this.disposed) {
      throw new Error("Arduino serial client is stopped");
    }

    const id = `arduino_${this.nextCommandId++}`;
    const resultPromise = new Promise<ArduinoCommandResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingCommands.delete(id);
        reject(new Error(`Arduino command timed out: ${action}`));
      }, this.commandTimeoutMs);
      this.pendingCommands.set(id, { resolve, reject, timer });
    });

    try {
      await this.transport.write(serializeArduinoMessage({
        id,
        action,
        ...(payload !== undefined ? { payload } : {}),
      }));
    } catch (error) {
      const pending = this.pendingCommands.get(id);
      if (pending) {
        this.pendingCommands.delete(id);
        clearTimeout(pending.timer);
        pending.reject(error instanceof Error ? error : new Error(String(error)));
      }
    }

    const result = await resultPromise;
    if (!result.success) {
      throw new Error(result.error || `Arduino command failed: ${action}`);
    }
    return result.payload;
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.failAllPending("Arduino serial client stopped");
    await this.transport.close();
  }

  private waitForHello(): Promise<ArduinoHello> {
    if (this.hello) return Promise.resolve(this.hello);
    return new Promise(resolve => this.helloWaiters.push(resolve));
  }

  private handleLine(line: string): void {
    let message;
    try {
      message = parseArduinoLine(line);
    } catch (error) {
      console.warn(`Arduino serial ignored malformed line: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }

    if ("type" in message && message.type === "hello") {
      this.hello = message;
      const waiters = this.helloWaiters.splice(0);
      waiters.forEach(resolve => resolve(message));
      return;
    }

    if ("id" in message && "success" in message) {
      this.resolveCommand(message);
      return;
    }

    if ("event" in message) {
      this.emitArduinoEvent(message);
    }
  }

  private resolveCommand(result: ArduinoCommandResult): void {
    const pending = this.pendingCommands.get(result.id);
    if (!pending) {
      console.warn(`Arduino serial ignored duplicate or unknown response id: ${result.id}`);
      return;
    }

    this.pendingCommands.delete(result.id);
    clearTimeout(pending.timer);
    pending.resolve(result);
  }

  private emitArduinoEvent(event: ArduinoEvent): void {
    const input: DeviceEventInput = {
      event: event.event,
      ...(event.payload !== undefined ? { payload: event.payload } : {}),
      severity: event.severity ?? "info",
      ...(event.occurredAt ? { occurredAt: event.occurredAt } : {}),
    };
    this.eventListeners.forEach(listener => listener(input));
  }

  private failAllPending(message: string): void {
    const pending = [...this.pendingCommands.values()];
    this.pendingCommands.clear();
    for (const command of pending) {
      clearTimeout(command.timer);
      command.reject(new Error(sanitizeSerialError(message)));
    }
  }
}

interface PendingCommand {
  resolve(result: ArduinoCommandResult): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
