import { AppError } from "../../../../shared/types/errorTypes.js";
import type { VideoUnderstandingCapabilities, VideoUnderstandingOptions } from '../../../domain/models/llms/LLMInfo.js';
import type { Message, MessageContentInput } from '../../../domain/models/messages/Message.js';

/** Pin the deployment default at admission. A resumed run must never silently change where data is sent. */
export function resolveVideoUnderstanding(
  trigger: Pick<Message<MessageContentInput>, 'content'>,
  history: Message[],
  capabilities?: VideoUnderstandingCapabilities,
  requested?: VideoUnderstandingOptions,
): VideoUnderstandingOptions | undefined {
  const videos = trigger.content.filter(part => part.type === 'video');
  const review = requested?.review ?? 'auto';
  const execution = requested?.execution ?? capabilities?.defaultExecutionMode;

  if (requested && (!capabilities || !execution || !capabilities.allowedExecutionModes.includes(execution)
    || !capabilities.reviewModes.includes(review))) {
    throw new AppError(422, 'Choose an available processing mode for this model.', { code: 'video_processing_unavailable' });
  }

  if (review !== 'auto' && videos.length !== 1) {
    throw new AppError(422, 'Attach exactly one video for this review.', { code: 'video_review_requires_one_clip' });
  }

  if (!capabilities || (!videos.length && !history.some(message => message.content.some(item => item.type === 'video')))) {
    return undefined;
  }

  return { ...requested, execution, review };
}
