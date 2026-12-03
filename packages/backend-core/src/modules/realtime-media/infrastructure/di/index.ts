import type { Container } from "inversify";
import type { RealtimeMediaRepository } from "../../domain/ports/RealtimeMediaRepository.js";
import type { RealtimeMediaProvider } from "../../application/ports/RealtimeMediaProvider.js";
import type { RealtimeMediaDeviceControl } from "../../application/ports/RealtimeMediaDeviceControl.js";
import type { RealtimeMediaAppService } from "../../application/services/RealtimeMediaAppService.js";
import { RealtimeMediaAppServiceImpl } from "../../application/services/RealtimeMediaAppServiceImpl.js";
import { KnexRealtimeMediaRepository } from "../persistence/repositories/KnexRealtimeMediaRepository.js";
import { LiveKitRealtimeMediaProvider } from "../providers/livekit/LiveKitRealtimeMediaProvider.js";
import { ConnectedDeviceRealtimeMediaControl } from "../services/ConnectedDeviceRealtimeMediaControl.js";
import { RealtimeMediaController } from "../api/RealtimeMediaController.js";
import { RealtimeMediaRouter } from "../api/RealtimeMediaRouter.js";
import { RealtimeMediaTypes } from "./types.js";
import type { RealtimeMediaStagingStore } from "../../application/ports/RealtimeMediaStagingStore.js";
import { ProviderRealtimeMediaStagingStore } from "../services/ProviderRealtimeMediaStagingStore.js";
import { RealtimeMediaRecordingFinalizer } from "../../application/services/RealtimeMediaRecordingFinalizer.js";
import type { RealtimeMediaVisionRunner } from "../../application/ports/RealtimeMediaVisionRunner.js";
import { CoreRealtimeMediaVisionRunner } from "../services/CoreRealtimeMediaVisionRunner.js";
import type { ConversationAppService } from "../../../../core/application/services/conversations/ConversationAppService.js";
import type { RunAppService } from "../../../../core/application/services/runs/RunAppService.js";
import type { ModelService } from "../../../../core/domain/services/models/ModelService.js";
import CoreTypes from "../../../../core/infrastructure/di/types.js";
import type { ConfigService } from "@gaia-framework/config";
import { DisabledRealtimeMediaProvider } from "../providers/DisabledRealtimeMediaProvider.js";
import { DisabledRealtimeMediaStagingStore } from "../services/DisabledRealtimeMediaStagingStore.js";

export function registerRealtimeMediaModule(container: Container): void {
  const config = container.get<ConfigService>(CoreTypes.ConfigService);
  const enabled = config.getOptionalBoolean("realtimeMedia.enabled") ?? false;

  container.bind<RealtimeMediaRepository>(RealtimeMediaTypes.Repository).to(KnexRealtimeMediaRepository).inSingletonScope();
  container.bind<RealtimeMediaProvider>(RealtimeMediaTypes.Provider)
    .to(enabled ? LiveKitRealtimeMediaProvider : DisabledRealtimeMediaProvider)
    .inSingletonScope();
  container.bind<RealtimeMediaStagingStore>(RealtimeMediaTypes.StagingStore)
    .to(enabled ? ProviderRealtimeMediaStagingStore : DisabledRealtimeMediaStagingStore)
    .inSingletonScope();
  container.bind<RealtimeMediaRecordingFinalizer>(RealtimeMediaTypes.RecordingFinalizer).to(RealtimeMediaRecordingFinalizer).inSingletonScope();
  container.bind<RealtimeMediaVisionRunner>(RealtimeMediaTypes.VisionRunner)
    .toDynamicValue(() => new CoreRealtimeMediaVisionRunner(
      () => container.get<ConversationAppService>(CoreTypes.ConversationAppService),
      () => container.get<RunAppService>(CoreTypes.RunAppService),
      () => container.get<ModelService>(CoreTypes.ModelService),
      config,
    ))
    .inSingletonScope();
  container.bind<RealtimeMediaDeviceControl>(RealtimeMediaTypes.DeviceControl).to(ConnectedDeviceRealtimeMediaControl).inSingletonScope();
  container.bind<RealtimeMediaAppService>(RealtimeMediaTypes.AppService).to(RealtimeMediaAppServiceImpl).inSingletonScope();
  container.bind<RealtimeMediaController>(RealtimeMediaTypes.Controller).to(RealtimeMediaController).inSingletonScope();
  container.bind<RealtimeMediaRouter>(RealtimeMediaTypes.Router).to(RealtimeMediaRouter).inSingletonScope();
}
