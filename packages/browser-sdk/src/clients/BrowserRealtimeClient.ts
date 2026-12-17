import { RealtimeClient, Transport } from "@gaia-framework/core-sdk";

interface TokenUsageData {
  audioInputTokens: number;
  textInputTokens: number;
  cachedInputTokens: number;
  audioOutputTokens: number;
  textOutputTokens: number;
}

export interface RealtimeSessionCallbacks {
  onUsage?: (usageData: TokenUsageData) => void;
  onTrack?: (trackEvent: RTCTrackEvent) => void;
  /** Present a play control when the browser requires a user gesture for remote audio. */
  onPlaybackBlocked?: (audio: HTMLAudioElement) => void;
  onToolCall?: (toolName: string, toolArguments: any, toolCallId: string, dc: RTCDataChannel) => Promise<void>;
  onEvent?: (eventData: any) => void;
  onError?: (error: Error) => void;
}

export class BrowserRealtimeClient extends RealtimeClient {
  constructor(transport: Transport) {
    super(transport);
  }

  async createRealtimeWebRtcSession(inStream: MediaStream, voice?: string, callbacks?: RealtimeSessionCallbacks) {
    const input = inStream.getAudioTracks().find(track => track.readyState !== 'ended');
    if (!input) {
      const error = new Error('Realtime voice requires a live audio track');
      callbacks?.onError?.(error);
      throw error;
    }

    const pc = new RTCPeerConnection();
    try {
      await this.connect(pc, input, voice, callbacks);
      return pc;
    } catch (error) {
      pc.close();
      callbacks?.onError?.(error instanceof Error ? error : new Error('WebRTC negotiation failed'));
      throw error;
    }
  }

  private async connect(pc: RTCPeerConnection, input: MediaStreamTrack, voice?: string, callbacks?: RealtimeSessionCallbacks) {
    pc.ontrack = e => {
      if (callbacks?.onTrack) {
        callbacks.onTrack(e);
      } else {
        const audio = new Audio();
        audio.srcObject = e.streams[0] ?? new MediaStream([e.track]);
        void audio.play().catch((error: unknown) => {
          if (error instanceof DOMException && error.name === 'NotAllowedError' && callbacks?.onPlaybackBlocked) {
            callbacks.onPlaybackBlocked(audio);
            return;
          }
          console.warn('Automatic remote audio playback was unavailable.', error);
        });
      }
    }

    pc.addTrack(input);

    const dc = pc.createDataChannel("oai-events");
    dc.addEventListener("message", async (e) => {
      try {
        const eventData = JSON.parse(e.data);

        if (eventData.type === 'response.done') {
          const usage = eventData.response?.usage;
          if (usage && callbacks?.onUsage) {
            const inputDetails = usage.input_token_details;
            const outputDetails = usage.output_token_details;
            const cachedDetails = inputDetails?.cached_tokens_details;
            callbacks.onUsage({
              audioInputTokens: Math.max(0, (inputDetails?.audio_tokens ?? 0) - (cachedDetails?.audio_tokens ?? 0)),
              textInputTokens: Math.max(0, (inputDetails?.text_tokens ?? 0) - (cachedDetails?.text_tokens ?? 0)),
              cachedInputTokens: inputDetails?.cached_tokens ?? 0,
              audioOutputTokens: outputDetails?.audio_tokens ?? 0,
              textOutputTokens: outputDetails?.text_tokens ?? 0
            });
          }

          // An interrupted response can have no output. A completed one can have several tool calls.
          for (const item of eventData.response?.output ?? []) {
            if (item.type === 'function_call' && item.status === 'completed') {
              await callbacks?.onToolCall?.(item.name, item.arguments, item.call_id, dc);
            }
          }
        }

        // Generic event
        if (callbacks?.onEvent) {
          callbacks.onEvent(eventData);
        }
      } catch (err) {
        console.error('Error parsing event data:', err);
        if (callbacks?.onError) {
          callbacks.onError(err as Error);
        }
      }
    });

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);

    if (!offer?.sdp) throw new Error('Failed to create offer');

    const answer = await this.startSession(offer.sdp, { voice });
    await pc.setRemoteDescription({
      type: 'answer',
      sdp: answer
    });
  }
}
