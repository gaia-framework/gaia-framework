import type { WorkspaceGuiClient } from '@gaia-framework/browser-sdk';

export type DesktopVideoClient = Pick<WorkspaceGuiClient, 'inspect'> & Partial<Pick<WorkspaceGuiClient, 'video' | 'openVideo'>>;

export function canPlayLiveKitDesktop(): boolean {
  return typeof RTCPeerConnection !== 'undefined' && typeof HTMLVideoElement !== 'undefined'
    && typeof HTMLVideoElement.prototype.requestVideoFrameCallback === 'function';
}

export function canOpenDesktopVideo(client: DesktopVideoClient): boolean {
  return (typeof VideoDecoder !== 'undefined' && !!(client.openVideo || client.video))
    || (!!client.openVideo && canPlayLiveKitDesktop());
}
