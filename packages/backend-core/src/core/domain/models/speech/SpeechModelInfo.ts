import { BaseModelInfo } from "../models/BaseModelInfo.js";

export interface SpeechToTextModelInfo extends BaseModelInfo {
  type: "speech_to_text";
}

export interface TextToSpeechModelInfo extends BaseModelInfo {
  type: "text_to_speech";
  supportsInstructions?: boolean;
}
