import { ReadlineParser, SerialPort } from "serialport";
import type { ArduinoSerialTransport } from "./ArduinoSerialTransport.js";

export interface NodeSerialTransportOptions {
  path: string;
  baudRate: number;
}

export class NodeSerialTransport implements ArduinoSerialTransport {
  private readonly path: string;
  private readonly baudRate: number;
  private port?: SerialPort;
  private closing = false;
  private readonly lineListeners: Array<(line: string) => void> = [];
  private readonly errorListeners: Array<(error: Error) => void> = [];

  constructor(options: NodeSerialTransportOptions) {
    this.path = options.path;
    this.baudRate = options.baudRate;
  }

  async open(): Promise<void> {
    if (this.port?.isOpen) return;

    const port = new SerialPort({
      path: this.path,
      baudRate: this.baudRate,
      autoOpen: false,
    });
    this.port = port;
    this.closing = false;
    const parser = port.pipe(new ReadlineParser({ delimiter: "\n" }));
    parser.on("data", line => {
      const text = String(line).trim();
      if (!text) return;
      this.lineListeners.forEach(listener => listener(text));
    });
    port.on("error", error => this.errorListeners.forEach(listener => listener(error)));
    port.on("close", () => {
      if (this.closing || this.port !== port) {
        return;
      }
      this.errorListeners.forEach(listener => listener(new Error(`Arduino serial port closed unexpectedly: ${this.path}`)));
    });

    await new Promise<void>((resolve, reject) => {
      port.open(error => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
  }

  async write(line: string): Promise<void> {
    const port = this.port;
    if (!port?.isOpen) {
      throw new Error("Arduino serial port is not open");
    }

    await new Promise<void>((resolve, reject) => {
      port.write(line, error => {
        if (error) {
          reject(error);
          return;
        }
        port.drain(drainError => {
          if (drainError) {
            reject(drainError);
            return;
          }
          resolve();
        });
      });
    });
  }

  async close(): Promise<void> {
    const port = this.port;
    this.port = undefined;
    if (!port?.isOpen) return;

    this.closing = true;
    await new Promise<void>((resolve, reject) => {
      port.close(error => {
        this.closing = false;
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
  }

  onLine(listener: (line: string) => void): void {
    this.lineListeners.push(listener);
  }

  onError(listener: (error: Error) => void): void {
    this.errorListeners.push(listener);
  }
}
