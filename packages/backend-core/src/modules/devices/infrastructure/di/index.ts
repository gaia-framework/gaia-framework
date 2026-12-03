import { Container } from "inversify";
import { ConnectedDeviceAppService } from "../../application/services/ConnectedDeviceAppService.js";
import { ConnectedDeviceAppServiceImpl } from "../../application/services/ConnectedDeviceAppServiceImpl.js";
import { ConnectedDeviceRepository } from "../../domain/ports/repositories/ConnectedDeviceRepository.js";
import { ConnectedDeviceDao } from "../persistence/dao/ConnectedDeviceDao.js";
import { KnexConnectedDeviceDao } from "../persistence/dao/knex/KnexConnectedDeviceDao.js";
import { ConnectedDeviceRepositoryImpl } from "../persistence/repositories/ConnectedDeviceRepositoryImpl.js";
import { ConnectedDevicesController } from "../api/ConnectedDevicesController.js";
import { ConnectedDevicesRouter } from "../api/ConnectedDevicesRouter.js";
import { DeviceTypes } from "./types.js";
import { SharedTypes } from "../../../../shared/di/types.js";
import { ConnectedDeviceActionAuditService } from "../../../../shared/application/services/devices/ConnectedDeviceActionAuditService.js";
import { ConnectedDeviceCredentialAuthService } from "../../../../shared/application/services/devices/ConnectedDeviceCredentialAuthService.js";
import { ConnectedDeviceEventRetentionMaintenanceTask } from "../maintenance/ConnectedDeviceEventRetentionMaintenanceTask.js";
import { ConnectedDeviceEventWatcherService } from "../../application/services/ConnectedDeviceEventWatcherService.js";
import { ConnectedDeviceRuleRunDispatcher } from "../../application/ports/services/ConnectedDeviceRuleRunDispatcher.js";
import { CoreConnectedDeviceRuleRunDispatcher } from "../services/CoreConnectedDeviceRuleRunDispatcher.js";
import { ConnectedDeviceRuleModelProvider } from "../../application/ports/services/ConnectedDeviceRuleModelProvider.js";
import { CoreConnectedDeviceRuleModelProvider } from "../services/CoreConnectedDeviceRuleModelProvider.js";
import { ConnectedDeviceRuleActionInvoker } from "../../application/ports/services/ConnectedDeviceRuleActionInvoker.js";
import { SharedConnectedDeviceRuleActionInvoker } from "../services/SharedConnectedDeviceRuleActionInvoker.js";
import { ConnectedDeviceActionsService } from "../../../../shared/application/services/devices/ConnectedDeviceActionsService.js";
import { RunAppService } from "../../../../core/application/services/runs/RunAppService.js";
import { ModelService } from "../../../../core/domain/services/models/ModelService.js";
import CoreTypes from "../../../../core/infrastructure/di/types.js";
import { LocalAgentToolService } from "../../../../core/infrastructure/ai/tools/implementations/localagent/LocalAgentToolService.js";
import { CompositeConnectedDeviceActionsService } from "../services/CompositeConnectedDeviceActionsService.js";
import { ConnectedDeviceSessionAuthority } from "../../../../shared/application/services/devices/ConnectedDeviceSessionAuthority.js";
import { ConnectedDeviceEventEvaluationWorkerService } from "../../application/services/ConnectedDeviceEventEvaluationWorkerService.js";
import { ConnectedDeviceEventIngestionService } from "../../application/services/ConnectedDeviceEventIngestionService.js";
import { ConnectedDeviceTransportRegistry } from "../../application/ports/services/ConnectedDeviceCommandTransport.js";
import { WebSocketConnectedDeviceTransport } from "../services/WebSocketConnectedDeviceTransport.js";
import { PersistedConnectedDeviceCommandTransport } from "../services/PersistedConnectedDeviceCommandTransport.js";
import { MqttCredentialProvisionerRegistry } from "../../application/ports/services/MqttCredentialProvisioner.js";
import { ConnectedDeviceMqttGatewayService } from "../../application/services/ConnectedDeviceMqttGatewayService.js";
import { ConnectedDeviceMqttGatewayFactoryRegistry } from "../../application/ports/services/ConnectedDeviceMqttGateway.js";
import type { ConnectedDeviceArtifactRepository } from "../../domain/ports/repositories/ConnectedDeviceArtifactRepository.js";
import { KnexConnectedDeviceArtifactRepository } from "../persistence/repositories/KnexConnectedDeviceArtifactRepository.js";
import type { ConnectedDeviceArtifactIngress } from "../../application/ports/services/ConnectedDeviceArtifactIngress.js";
import { ConnectedDeviceArtifactIngressService } from "../../application/services/ConnectedDeviceArtifactIngressService.js";
import { ConnectedDeviceArtifactCleanupMaintenanceTask } from "../maintenance/ConnectedDeviceArtifactCleanupMaintenanceTask.js";

export function registerDevicesModule(container: Container) {
  container.bind<MqttCredentialProvisionerRegistry>(DeviceTypes.MqttCredentialProvisionerRegistry)
    .toConstantValue(new MqttCredentialProvisionerRegistry());
  container.bind<ConnectedDeviceMqttGatewayFactoryRegistry>(DeviceTypes.ConnectedDeviceMqttGatewayFactoryRegistry)
    .toConstantValue(new ConnectedDeviceMqttGatewayFactoryRegistry());
  container.bind<ConnectedDeviceMqttGatewayService>(DeviceTypes.ConnectedDeviceMqttGatewayService)
    .to(ConnectedDeviceMqttGatewayService)
    .inSingletonScope();
  container.bind<ConnectedDeviceArtifactRepository>(DeviceTypes.ConnectedDeviceArtifactRepository)
    .to(KnexConnectedDeviceArtifactRepository)
    .inSingletonScope();
  container.bind<ConnectedDeviceArtifactIngress>(DeviceTypes.ConnectedDeviceArtifactIngress)
    .to(ConnectedDeviceArtifactIngressService)
    .inSingletonScope();
  container.bind<ConnectedDeviceArtifactCleanupMaintenanceTask>(DeviceTypes.ConnectedDeviceArtifactCleanupMaintenanceTask)
    .to(ConnectedDeviceArtifactCleanupMaintenanceTask)
    .inSingletonScope();
  container.bind<ConnectedDeviceAppService>(DeviceTypes.ConnectedDeviceAppService).to(ConnectedDeviceAppServiceImpl).inSingletonScope();
  container.bind<ConnectedDeviceActionAuditService>(SharedTypes.ConnectedDeviceActionAuditService).toService(DeviceTypes.ConnectedDeviceAppService);
  container.bind<ConnectedDeviceCredentialAuthService>(SharedTypes.ConnectedDeviceCredentialAuthService).toService(DeviceTypes.ConnectedDeviceAppService);
  container.bind<ConnectedDeviceSessionAuthority>(SharedTypes.ConnectedDeviceSessionAuthority).toService(DeviceTypes.ConnectedDeviceAppService);
  container.bind<ConnectedDeviceRepository>(DeviceTypes.ConnectedDeviceRepository).to(ConnectedDeviceRepositoryImpl).inSingletonScope();
  container.bind<ConnectedDeviceDao>(DeviceTypes.ConnectedDeviceDao).to(KnexConnectedDeviceDao).inSingletonScope();
  container.bind<ConnectedDevicesController>(DeviceTypes.ConnectedDevicesController).to(ConnectedDevicesController).inSingletonScope();
  container.bind<ConnectedDevicesRouter>(DeviceTypes.ConnectedDevicesRouter).to(ConnectedDevicesRouter).inSingletonScope();
  container.bind<ConnectedDeviceEventRetentionMaintenanceTask>(DeviceTypes.ConnectedDeviceEventRetentionMaintenanceTask).to(ConnectedDeviceEventRetentionMaintenanceTask).inSingletonScope();
  container.bind<ConnectedDeviceRuleRunDispatcher>(DeviceTypes.ConnectedDeviceRuleRunDispatcher)
    .toDynamicValue(() => new CoreConnectedDeviceRuleRunDispatcher(
      () => container.get<RunAppService>(CoreTypes.RunAppService),
    ))
    .inSingletonScope();
  container.bind<ConnectedDeviceRuleModelProvider>(DeviceTypes.ConnectedDeviceRuleModelProvider)
    .toDynamicValue(() => new CoreConnectedDeviceRuleModelProvider(
      () => container.get<ModelService>(CoreTypes.ModelService),
    ))
    .inSingletonScope();
  container.bind<ConnectedDeviceRuleActionInvoker>(DeviceTypes.ConnectedDeviceRuleActionInvoker)
    .toDynamicValue(() => new SharedConnectedDeviceRuleActionInvoker(
      () => container.get<ConnectedDeviceActionsService>(SharedTypes.ConnectedDeviceActionsService),
    ))
    .inSingletonScope();
  container.bind<ConnectedDeviceEventWatcherService>(DeviceTypes.ConnectedDeviceEventWatcherService).to(ConnectedDeviceEventWatcherService).inSingletonScope();
  container.bind<ConnectedDeviceEventIngestionService>(DeviceTypes.ConnectedDeviceEventIngestionService).to(ConnectedDeviceEventIngestionService).inSingletonScope();
  container.bind<ConnectedDeviceEventEvaluationWorkerService>(DeviceTypes.ConnectedDeviceEventEvaluationWorkerService).to(ConnectedDeviceEventEvaluationWorkerService).inSingletonScope();
  container.bind<ConnectedDeviceTransportRegistry>(DeviceTypes.ConnectedDeviceTransportRegistry)
    .toDynamicValue(() => {
      const registry = new ConnectedDeviceTransportRegistry();
      registry.registerCommandTransport(new WebSocketConnectedDeviceTransport(
        () => container.get<LocalAgentToolService>(CoreTypes.LocalAgentToolService),
        () => container.get<ConnectedDeviceAppService>(DeviceTypes.ConnectedDeviceAppService),
      ));
      registry.registerCommandTransport(new PersistedConnectedDeviceCommandTransport(
        "embedded_http",
        () => container.get<ConnectedDeviceAppService>(DeviceTypes.ConnectedDeviceAppService),
      ));
      registry.registerCommandTransport(new PersistedConnectedDeviceCommandTransport(
        "mqtt",
        () => container.get<ConnectedDeviceAppService>(DeviceTypes.ConnectedDeviceAppService),
      ));
      return registry;
    })
    .inSingletonScope();
  if (container.isBound(SharedTypes.ConnectedDeviceActionsService)) {
    container.unbind(SharedTypes.ConnectedDeviceActionsService);
  }
  container.bind<ConnectedDeviceActionsService>(SharedTypes.ConnectedDeviceActionsService)
    .toDynamicValue(() => new CompositeConnectedDeviceActionsService(
      () => container.get<ConnectedDeviceAppService>(DeviceTypes.ConnectedDeviceAppService),
      container.get<ConnectedDeviceTransportRegistry>(DeviceTypes.ConnectedDeviceTransportRegistry),
    ))
    .inSingletonScope();
}
