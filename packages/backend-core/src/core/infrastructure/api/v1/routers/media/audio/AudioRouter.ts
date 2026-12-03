import { Router } from 'express';
import { inject, injectable } from 'inversify';
import CoreTypes from '../../../../../di/types.js';
import { SpeechRouter } from './SpeechRouter.js';
import { VoiceRouter } from './VoiceRouter.js';

@injectable()
export class AudioRouter {
  public router: Router;

  constructor(
    @inject(CoreTypes.SpeechRouter) private readonly speechRouter: SpeechRouter,
    @inject(CoreTypes.VoiceRouter) private readonly voiceRouter: VoiceRouter
  ) {
    this.router = Router();
    this.initializeRoutes();
  }

  private initializeRoutes() {
    this.router.use('/speech', this.speechRouter.router);
    this.router.use('/voices', this.voiceRouter.router);
  }
}