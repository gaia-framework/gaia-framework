export interface VoiceRoomGrant {
  transport: 'webrtc';
  mediaGeneration: number;
  url: string;
  token: string;
  room: string;
  identity: string;
  assistantIdentity: string;
  assistantTrack: string;
  microphoneTrack: string;
}

export interface VoiceRoomBinding {
  room: string;
  mediaGeneration: number;
  microphoneIdentity: string;
  assistantIdentity: string;
  microphoneTrack: string;
  assistantTrack: string;
}
