/** Ephemeral display media. Both ends receive the binding from their own verified authority. */
export interface DesktopVideoBinding { localCursor?: boolean; frameRate?: 12 | 30 | 60; workspaceId: string; generation: number; userId: string; parentRunId: string }
export type DesktopVideoChannel = 'demand' | 'frame' | 'livekit-demand' | 'livekit-ready';
export interface DesktopVideoTransport {
  providerForProfile?(profileId: string): 'https' | 'livekit';
  publish(binding: DesktopVideoBinding, kind: DesktopVideoChannel, message: string): Promise<void>;
  subscribe(binding: DesktopVideoBinding, kind: DesktopVideoChannel, receive: (message: string) => void, signal: AbortSignal): Promise<void>;
}
