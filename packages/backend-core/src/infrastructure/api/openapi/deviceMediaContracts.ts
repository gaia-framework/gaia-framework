import type { HttpApiContract } from '../../../shared/http/openapi/HttpApiContract.js';
import { audioHttpContract } from '../../../core/infrastructure/api/v1/routers/media/audio/openapi/AudioRouter.openapi.js';
import { mediaHttpContract } from '../../../core/infrastructure/api/v1/routers/media/library/openapi/MediaRouter.openapi.js';
import { mediaContentHttpContract } from '../../../core/infrastructure/api/v1/routers/media/library/openapi/MediaContentRouter.openapi.js';
import { imagesHttpContract } from '../../../core/infrastructure/api/v1/routers/media/images/ImagesRouter.openapi.js';
import { videosHttpContract } from '../../../core/infrastructure/api/v1/routers/media/videos/VideosRouter.openapi.js';
import { musicHttpContract } from '../../../core/infrastructure/api/v1/routers/media/music/MusicRouter.openapi.js';
import { realtimeHttpContract } from '../../../core/infrastructure/api/v1/routers/media/live/openapi/RealtimeRouter.openapi.js';
import { speechHttpContract } from '../../../core/infrastructure/api/v1/routers/media/audio/openapi/SpeechRouter.openapi.js';
import { voiceHttpContract } from '../../../core/infrastructure/api/v1/routers/media/audio/openapi/VoiceRouter.openapi.js';
import { voiceSessionHttpContract } from '../../../core/infrastructure/api/v1/routers/media/live/openapi/VoiceSessionRouter.openapi.js';
import { connectedDevicesHttpContract } from '../../../modules/devices/infrastructure/api/openapi/ConnectedDevicesRouter.openapi.js';
import { realtimeMediaHttpContract } from '../../../modules/realtime-media/infrastructure/api/openapi/RealtimeMediaRouter.openapi.js';

export const deviceMediaHttpContracts: HttpApiContract[] = [
  audioHttpContract,
  mediaHttpContract,
  mediaContentHttpContract,
  imagesHttpContract,
  videosHttpContract,
  musicHttpContract,
  realtimeHttpContract,
  speechHttpContract,
  voiceHttpContract,
  voiceSessionHttpContract,
  connectedDevicesHttpContract,
  realtimeMediaHttpContract,
];
