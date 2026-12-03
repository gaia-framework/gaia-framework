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
    if (voice) {
      // Ignore voice for nows
    }
    
    const pc = new RTCPeerConnection();
    
    pc.ontrack = e => {
      if (callbacks?.onTrack) {
        callbacks.onTrack(e);
      } else {
        const audio = new Audio();
        audio.srcObject = e.streams[0];
        void audio.play().catch((error: unknown) => {
          if (error instanceof DOMException && error.name === 'NotAllowedError' && callbacks?.onPlaybackBlocked) {
            callbacks.onPlaybackBlocked(audio);
            return;
          }
          console.warn('Automatic remote audio playback was unavailable.', error);
        });
      }
    }

    pc.addTrack(inStream.getTracks()[0])

    const dc = pc.createDataChannel("oai-events");
    dc.addEventListener("message", async (e) => {
      try {
        const eventData = JSON.parse(e.data);

        // Usage event
        if (eventData.type === 'response.done' && eventData.response?.usage) {
          const { usage } = eventData.response;
          const inputDetails = usage.input_token_details;
          const outputDetails = usage.output_token_details;
          const cachedDetails = inputDetails.cached_tokens_details;

          const currentStats: TokenUsageData = {
            audioInputTokens: inputDetails.audio_tokens - cachedDetails.audio_tokens,
            textInputTokens: inputDetails.text_tokens - cachedDetails.text_tokens,
            cachedInputTokens: inputDetails.cached_tokens,
            audioOutputTokens: outputDetails.audio_tokens,
            textOutputTokens: outputDetails.text_tokens
          };

          if (callbacks?.onUsage) {
            callbacks.onUsage(currentStats);
          }
        }

        // Tool function call
        if (eventData.type === "response.done" && eventData.response.output[0].type === "function_call" && eventData.response.output[0].status === "completed") {
          const toolName = eventData.response.output[0].name;
          const toolArgs = eventData.response.output[0].arguments;
          const toolCallId = eventData.response.output[0].call_id;

          if (callbacks?.onToolCall) {
            await callbacks.onToolCall(toolName, toolArgs, toolCallId, dc);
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

    if (!offer?.sdp) {
      const error = new Error('Failed to create offer');
      callbacks?.onError?.(error);
      throw error;
    }

    const answer = await this.startSession(offer.sdp);
    await pc.setRemoteDescription({
      type: 'answer',
      sdp: answer
    });

    return pc;
  }
}
