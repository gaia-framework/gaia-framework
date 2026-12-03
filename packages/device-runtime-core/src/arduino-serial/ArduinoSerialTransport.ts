export interface ArduinoSerialTransport {
  open(): Promise<void>;
  write(line: string): Promise<void>;
  close(): Promise<void>;
  onLine(listener: (line: string) => void): void;
  onError(listener: (error: Error) => void): void;
}
