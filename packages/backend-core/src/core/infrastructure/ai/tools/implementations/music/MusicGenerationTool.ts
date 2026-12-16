import { inject, injectable } from 'inversify';
import type { ConfigService } from '@gaia-framework/config';
import { BaseTool } from '../../base/BaseTool.js';
import type { ToolFunctionSpec } from '../../base/ToolSpec.js';
import { ToolExecutionFailure } from '../../executors/ToolExecutionFailure.js';
import type { MusicAppService } from '../../../../../application/services/media/MusicAppService.js';
import { musicRequest } from '../../../../../domain/models/media/MusicRequest.js';
import { MusicGenerationFailure } from '../../../../../domain/ports/ai/music/MusicGenerationProvider.js';
import CoreTypes from '../../../../di/types.js';

@injectable()
export class MusicGenerationTool extends BaseTool {
  readonly id = 'musicGeneration';
  readonly description = 'Generate and edit music';

  constructor(
    @inject(CoreTypes.MusicAppService) private readonly music: MusicAppService,
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
  ) {
    super();
  }

  getEnabledOverride() {
    return this.config.getOptionalBoolean('tools.capabilities.musicGeneration.enabled') === true
      && this.music.models().length > 0;
  }

  getFunctions(): ToolFunctionSpec[] {
    return [{
      isEnabled: () => this.getEnabledOverride(),
      schema: {
        name: 'generate_music',
        description: 'Create music, including instrumental songs and vocals. For edits use the saved generated song ID. Use a single instrumental MP3/WAV reference only when requested. Each generation or edit may incur a charge.',
        parameters: {
          type: 'object', additionalProperties: false, required: ['prompt'],
          properties: {
            prompt: { type: 'string', description: 'Describe the song, lyrics, approximate length and sections or requested edits with timestamps.' },
            model: { type: 'string', description: 'Optional configured music model ID. Omit for the default.' },
            format: { type: 'string', enum: ['mp3', 'wav'] },
            referenceMediaId: { type: 'string', description: 'Use "attached" for the single, full-length instrumental attachment. Never combine with editMediaId.' },
            editMediaId: { type: 'string', description: 'GAIA media ID of a previously generated song to revise, extend or change one instrument.' },
          },
        },
      },
      handler: async (args, userId, _conversationId, context) => {
        const parsed = musicRequest.safeParse(args);
        if (!parsed.success || !userId) {
          throw new ToolExecutionFailure('music_invalid', false, 'not_executed', 'Invalid music generation options.');
        }
        const input = parsed.data;
        if (input.referenceMediaId) {
          const ids = context?.triggerAudioIds;
          if (ids?.length !== 1 || (input.referenceMediaId !== 'attached' && input.referenceMediaId !== ids[0])) {
            throw new ToolExecutionFailure('music_invalid', false, 'not_executed', 'Attach one complete instrumental MP3 or WAV without a selected range.');
          }
          input.referenceMediaId = ids[0];
        }
        try {
          const saved = await this.music.generate(userId, input, context?.abortSignal);
          return { audio: [{ type: 'audio', mediaId: saved.id }] };
        } catch (error) {
          if (error instanceof MusicGenerationFailure) {
            throw new ToolExecutionFailure(error.code, false, error.uncertain ? 'unknown' : 'not_executed', error.message);
          }
          throw error;
        }
      },
    }];
  }
}
