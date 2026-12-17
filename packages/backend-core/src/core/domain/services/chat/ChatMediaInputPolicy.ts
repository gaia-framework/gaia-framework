import { createAIExecutionFailure } from '../../errors/AIExecutionFailure.js';
import type { ModelInputLimits } from '../../models/llms/LLMInfo.js';
import type { Message, MessageContentInput } from '../../models/messages/Message.js';

type InputMessage = Pick<Message<MessageContentInput>, 'content'>;
type Modalities = readonly string[] | undefined;

const historyNotes = {
  image: '[GAIA omitted an earlier image. The current model cannot inspect it directly. Use earlier replies for reported findings.]',
  video: '[GAIA omitted the original video from this request after a model switch. Earlier replies may come from a video-capable model. Use their reported findings for follow-ups. The current model cannot inspect the clip directly.]',
  audio: '[GAIA omitted the original audio from this request after a model switch. Earlier replies may come from an audio-capable model. Use their reported findings for follow-ups. The current model cannot listen to the recording directly.]',
};

function isRecording(type: string): type is 'audio' | 'video' {
  return type === 'audio' || type === 'video';
}

function isChatAttachment(type: string): type is keyof typeof historyNotes {
  return type === 'image' || isRecording(type);
}

export function hasRecording(message: InputMessage): boolean {
  return message.content.some(item => isRecording(item.type));
}

export function hasChatAttachment(message: InputMessage): boolean {
  return message.content.some(item => isChatAttachment(item.type));
}

/** Apply intake limits to newly submitted media only, before storage or provider dispatch. */
export function assertAttachmentLimits(message: InputMessage, limits?: ModelInputLimits): void {
  if (!limits) return;

  const counts = { image: 0, audio: 0, video: 0 };
  let inlineBytes = 0;

  for (const part of message.content) {
    if (part.type !== 'image' && part.type !== 'audio' && part.type !== 'video') continue;
    counts[part.type]++;

    if ('url' in part && typeof part.url === 'string' && /^data:/i.test(part.url)) {
      inlineBytes += Buffer.byteLength(part.url);
    }
  }

  if (counts.image + counts.audio + counts.video > (limits.maxAttachments ?? Infinity)
    || counts.image > (limits.maxImages ?? Infinity)
    || counts.audio > (limits.maxAudioFiles ?? Infinity)
    || counts.video > (limits.maxVideos ?? Infinity)
    || inlineBytes > (limits.maxInlineBytes ?? Infinity)) {
    throw createAIExecutionFailure('media_input_too_large');
  }
}

export function assertRecordingSupport(message: InputMessage, modalities: Modalities): void {
  if (message.content.some(item => isRecording(item.type) && !modalities?.includes(item.type))) {
    throw createAIExecutionFailure('unsupported_media_input');
  }
}

/** Replace only unsupported historical attachments before resolving any bytes. */
export function projectMediaHistory(
  history: Message[],
  modalities: Modalities,
  limits?: ModelInputLimits,
  trigger?: InputMessage,
): Message[] {
  // Keep the newest attachments that fit after the current turn.
  const remaining = {
    image: limits?.maxImages ?? Infinity,
    audio: limits?.maxAudioFiles ?? Infinity,
    video: limits?.maxVideos ?? Infinity,
  };
  for (const part of trigger?.content ?? []) {
    if (isChatAttachment(part.type)) remaining[part.type]--;
  }

  return [...history].reverse().map(message => {
    if (!hasChatAttachment(message)) return message;

    return {
      ...message,
      content: [...message.content].reverse().map(item => {
        if (!isChatAttachment(item.type)) return item;
        // Older providers may accept images without declaring modalities. Recordings always require explicit support.
        const supported = modalities?.includes(item.type) ?? item.type === 'image';
        if (!supported) return { type: 'text' as const, text: historyNotes[item.type] };
        if (remaining[item.type]-- > 0) return item;

        return { type: 'text' as const, text: `[Earlier ${item.type} omitted to fit the model’s attachment limit.]` };
      }).reverse(),
    };
  }).reverse();
}
