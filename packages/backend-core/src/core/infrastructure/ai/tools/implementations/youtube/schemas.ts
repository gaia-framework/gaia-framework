import { defineFunctionToolSchemas } from "../../../../../domain/models/tools/schemas/FunctionToolSchema.js";

export const youtubeToolSchemas = defineFunctionToolSchemas({
  transcribe_youtube_video: {
    "name": "transcribe_youtube_video",
    "description": "Transcribe a YouTube video's audio to text. Uses existing YouTube captions when available, otherwise downloads and transcribes the audio stream.",
    "parameters": {
      "type": "object",
      "properties": {
        "url": {
          "type": "string",
          "description": "The YouTube video URL or video ID."
        },
        "preferExistingCaptions": {
          "type": "boolean",
          "description": "Whether to use existing YouTube captions when available before falling back to audio transcription.",
          "default": true
        },
        "segmentDurationSeconds": {
          "type": "number",
          "description": "Optional audio chunk duration in seconds. Defaults to 900 seconds."
        }
      },
      "required": ["url"],
      "additionalProperties": false,
    }
  },
  summarize_youtube_video: {
    "name": "summarize_youtube_video",
    "description": "Fetch a YouTube video transcript so the assistant can summarize it. Uses existing YouTube captions when available, otherwise transcribes the audio stream.",
    "parameters": {
      "type": "object",
      "properties": {
        "url": {
          "type": "string",
          "description": "The YouTube video URL or video ID."
        },
        "preferExistingCaptions": {
          "type": "boolean",
          "description": "Whether to use existing YouTube captions when available before falling back to audio transcription.",
          "default": true
        },
        "segmentDurationSeconds": {
          "type": "number",
          "description": "Optional audio chunk duration in seconds. Defaults to 900 seconds."
        }
      },
      "required": ["url"],
      "additionalProperties": false,
    }
  },
});
