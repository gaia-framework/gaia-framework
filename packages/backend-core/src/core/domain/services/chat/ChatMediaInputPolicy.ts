import { createAIExecutionFailure } from '../../errors/AIExecutionFailure.js';
import type { ModelInputLimits } from '../../models/llms/LLMInfo.js';
import type { Message, MessageContentInput } from '../../models/messages/Message.js';

type InputMessage = Pick<Message<MessageContentInput>, 'content'>;
type Modalities = readonly string[] | undefined;

const historyNotes = {
  video: '[GAIA omitted the original video from this request after a model switch. Earlier replies may come from a video-capable model. Use their reported findings for follow-ups. The current model cannot inspect the clip directly.]',
  audio: '[GAIA omitted the original audio from this request after a model switch. Earlier replies may come from an audio-capable model. Use their reported findings for follow-ups. The current model cannot listen to the recording directly.]',
};

function isRecording(type: string): type is keyof typeof historyNotes {
  return type === 'audio' || type === 'video';
}

export function hasRecording(message: InputMessage): boolean {
  return message.content.some(item => isRecording(item.type));
}

export function hasChatAttachment(message: InputMessage): boolean {
  return message.content.some(item => item.type === 'image' || isRecording(item.type));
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
  // Per-request recording counts include history. Keep the newest clips that fit after the current turn.
  const remaining = { audio: limits?.maxAudioFiles ?? Infinity, video: limits?.maxVideos ?? Infinity };
  for (const part of trigger?.content ?? []) {
    if (isRecording(part.type)) remaining[part.type]--;
  }

  return [...history].reverse().map(message => {
    if (!hasRecording(message)) return message;

    return {
      ...message,
      content: [...message.content].reverse().map(item => {
        if (!isRecording(item.type)) return item;
        if (!modalities?.includes(item.type)) return { type: 'text' as const, text: historyNotes[item.type] };
        if (remaining[item.type]-- > 0) return item;

        return { type: 'text' as const, text: `[Earlier ${item.type} omitted to fit the model’s attachment limit.]` };
      }).reverse(),
    };
  }).reverse();
}
