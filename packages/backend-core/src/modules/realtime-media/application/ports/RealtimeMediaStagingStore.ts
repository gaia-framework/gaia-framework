export interface RealtimeMediaStagingStore {
  downloadToFile(objectKey: string, destinationPath: string, maximumBytes: number, signal?: AbortSignal): Promise<number>;
  delete(objectKey: string): Promise<void>;
}
