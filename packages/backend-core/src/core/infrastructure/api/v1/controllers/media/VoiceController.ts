import { injectable, inject } from 'inversify';
import { Response } from 'express';
import { VoiceManagementError } from '../../../../../domain/models/voices/VoiceCloning.js';
import { z } from 'zod';
import { LoggerService } from '../../../../../domain/ports/services/LoggerService.js';
import { VoiceAppService } from '../../../../../application/services/media/VoiceAppService.js';
import CoreTypes from '../../../../di/types.js';
import { CloneVoiceRequestSchema } from '../../requests/voice/CloneVoiceRequestSchema.js';
import { SpeechVoices } from '../../../../../domain/models/speech/SpeechVoices.js';
import type { VoiceCloneFile } from '../../../../../domain/models/speech/VoiceCloneFile.js';
import { AuthenticatedRequest } from '../../../../../../main.js';
import { UserVoice } from '../../../../../domain/models/voices/UserVoice.js';
import { ConfigService } from '@gaia-framework/config';

@injectable()
export class VoiceController {
  constructor(
    @inject(CoreTypes.VoiceAppService) private readonly voiceAppService: VoiceAppService,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
  ) {}

  async list(req: AuthenticatedRequest, res: Response) {
    const userId = req.userId;
    if (!userId) {
      res.status(401).json({ error: 'Unauthorized: Missing userId in request' });
      return;
    }

    try {
      const speechVoices: SpeechVoices = await this.voiceAppService.list(userId);
      res.status(200).json(speechVoices);
    } catch {
      this.loggerService.error('Error listing voices.');
      res.status(500).json({ error: 'Could not load speech voices.' });
    }
  }

  async cloningCapabilities(req: AuthenticatedRequest, res: Response): Promise<void> {
    if (!req.userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const enabled = this.configService.getBoolean('ai.speech.enableVoiceCloning') === true;
    const availability = enabled
      ? await this.voiceAppService.cloningAvailability()
      : { available: false, reason: 'Voice cloning is disabled on this server.' };

    const result = { ...availability, provider: 'elevenlabs' };
    if (enabled && this.configService.getOptionalBoolean('ai.speech.providers.minimax.enabled')) {
      const miniMax = await this.voiceAppService.cloningAvailability('minimax');
      if (miniMax.available) {
        const providers = availability.available ? ['elevenlabs', 'minimax'] : ['minimax'];
        res.status(200).json({ ...result, providers });
        return;
      }
    }

    res.status(200).json(result);
  }

  async mine(req: AuthenticatedRequest, res: Response): Promise<void> {
    if (!req.userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    try {
      res.status(200).json({ voices: await this.voiceAppService.listOwnedVoices(req.userId) });
    } catch {
      res.status(500).json({ error: 'Could not load your voices.' });
    }
  }

  async deleteVoice(req: AuthenticatedRequest, res: Response): Promise<void> {
    if (!req.userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    try {
      await this.voiceAppService.deleteVoice(req.userId, String(req.params.id));
      res.status(204).end();
    } catch (error) {
      this.respondToFailure(error, res);
    }
  }

  async cloneVoice(req: AuthenticatedRequest, res: Response): Promise<void> {
    if (!req.userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    if (this.configService.getBoolean('ai.speech.enableVoiceCloning') !== true) {
      res.status(503).json({ error: 'Voice cloning is disabled on this server.' });
      return;
    }

    try {
      const validatedBody = CloneVoiceRequestSchema.parse({
        ...req.body,
        files: req.files,
      });

      const { description, name = `clonedvoice-${Date.now()}`, labels, provider } = validatedBody;

      const userId = req.userId;
      const updatedLabels = labels ? JSON.parse(labels) : {};
      updatedLabels.userId = userId;
      const updatedLabelsString = JSON.stringify(updatedLabels);

      const files: VoiceCloneFile[] = validatedBody.files.map((file) => ({
        originalname: file.originalname,
        buffer: file.buffer,
        mimetype: file.mimetype,
        size: file.size,
      }));

      const userVoice: UserVoice = await this.voiceAppService.cloneVoice(
        userId,
        description,
        name,
        files,
        updatedLabelsString,
        provider,
      );

      res.status(200).json(userVoice);
    } catch (error) {
      if (error instanceof z.ZodError) {
        res.status(400).json({ error: 'Invalid voice name, labels or audio samples.' });
      } else {
        this.respondToFailure(error, res);
      }
    }
  }

  private respondToFailure(error: unknown, res: Response): void {
    if (error instanceof VoiceManagementError) {
      res.status(error.status).json({ error: error.message });
      return;
    }

    this.loggerService.error('Voice management operation failed.');
    res.status(500).json({
      error: 'The voice operation could not be confirmed. Refresh My voices before trying again.',
    });
  }
}
