import 'reflect-metadata';
import { Container } from 'inversify';
import type { ConfigService } from '@gaia-framework/config';
import CoreTypes from '../../../core/infrastructure/di/types.js';
import { registerDatabaseClient } from '../../di/registerDatabaseClient.js';
import { DefaultContentMediaService } from '../../../core/application/services/media/DefaultContentMediaService.js';
import { MediaDeliveryServiceImpl } from '../../../core/application/services/media/MediaDeliveryServiceImpl.js';
import { MediaUploadServiceImpl } from '../../../core/application/services/media/MediaUploadServiceImpl.js';
import { KnexMediaDao } from '../../../core/infrastructure/persistence/dao/knex/KnexMediaDao.js';
import { MediaRepositoryImpl } from '../../../core/infrastructure/persistence/repositories/media/MediaRepositoryImpl.js';
import { KnexMediaReferenceRecorder } from '../../../core/infrastructure/persistence/repositories/media/KnexMediaReferenceRecorder.js';
import { KnexVoiceSessionRepository } from '../../../core/infrastructure/persistence/repositories/voice/KnexVoiceSessionRepository.js';
import { WinstonLoggerService } from '../../../core/infrastructure/services/logging/WinstonLoggerService.js';
import { MediaFormatPolicyImpl } from '../../../core/infrastructure/services/media/MediaFormatPolicyImpl.js';
import { SafeHttpRemoteMediaFetcher } from '../../../core/infrastructure/services/media/SafeHttpRemoteMediaFetcher.js';
import { ObjectStorageServiceAdapter } from '../../../core/infrastructure/services/storage/ObjectStorageServiceAdapter.js';
import { AzureBlobStorageService } from '../../../core/infrastructure/services/storage/azure/AzureBlobStorageService.js';
import { FilesystemBlobStorageService } from '../../../core/infrastructure/services/storage/filesystem/FilesystemBlobStorageService.js';
import { TelemetryMetricsService } from '../../../core/infrastructure/services/telemetry/TelemetryMetricsService.js';

/** Standalone media composition uses the same services without API or task-execution bindings. */
export function createVoiceMediaContainer(config: ConfigService): Container {
  const container = new Container();

  container.bind(CoreTypes.ConfigService).toConstantValue(config);
  registerDatabaseClient(container, config);

  container.bind(CoreTypes.LoggerService).to(WinstonLoggerService).inSingletonScope();
  container.bind(CoreTypes.MetricsService).to(TelemetryMetricsService).inSingletonScope();
  container.bind(CoreTypes.MediaDao).to(KnexMediaDao).inSingletonScope();
  container.bind(CoreTypes.MediaRepository).to(MediaRepositoryImpl).inSingletonScope();
  container.bind(CoreTypes.MediaReferenceRecorder).to(KnexMediaReferenceRecorder).inSingletonScope();
  container.bind(CoreTypes.VoiceSessionRepository).to(KnexVoiceSessionRepository).inSingletonScope();

  container.bind(CoreTypes.ContentMediaService).to(DefaultContentMediaService).inSingletonScope();
  container.bind(CoreTypes.MediaUploadService).to(MediaUploadServiceImpl).inSingletonScope();
  container.bind(CoreTypes.MediaDeliveryService).to(MediaDeliveryServiceImpl).inSingletonScope();
  container.bind(CoreTypes.RemoteMediaFetcher).to(SafeHttpRemoteMediaFetcher).inSingletonScope();
  container.bind(CoreTypes.MediaFormatPolicy).to(MediaFormatPolicyImpl).inSingletonScope();
  container.bind(CoreTypes.ObjectStorageService).to(ObjectStorageServiceAdapter).inSingletonScope();

  if (config.getString('objectStorage.provider') === 'azure') {
    container.bind(AzureBlobStorageService).toSelf().inSingletonScope();
    container.bind(CoreTypes.BlobStorageService).toService(AzureBlobStorageService);
    container.bind(CoreTypes.ObjectStorageLifecycleService).toService(AzureBlobStorageService);
  } else {
    container.bind(FilesystemBlobStorageService).toSelf().inSingletonScope();
    container.bind(CoreTypes.BlobStorageService).toService(FilesystemBlobStorageService);
    container.bind(CoreTypes.ObjectStorageLifecycleService).toService(FilesystemBlobStorageService);
    container.bind(CoreTypes.SignedBlobContentService).toService(FilesystemBlobStorageService);
  }

  return container;
}
