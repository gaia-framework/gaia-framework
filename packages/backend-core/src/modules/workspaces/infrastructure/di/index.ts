import type { WorkspaceGuiAppService } from '../../../../shared/application/services/workspaces/desktop/WorkspaceGuiAppService.js';
import { WorkspaceGuiControlService } from '../../application/services/gui/WorkspaceGuiControlService.js';
import { WorkspaceGuiInputDispatcher } from '../../application/services/gui/WorkspaceGuiInputDispatcher.js';
import { KnexWorkspaceGuiControlRepository } from '../persistence/repositories/KnexWorkspaceGuiControlRepository.js';
import { RoutedWorkspaceGuiTerminalReceiptReader } from '../runners/RoutedWorkspaceGuiTerminalReceiptReader.js';
import type { DesktopVideoTransport } from '../../../../shared/application/services/workspaces/desktop/DesktopVideoTransport.js';
import { DesktopInputServiceFactory } from '../api/desktop/DesktopInputSocket.js';
import { WorkspaceGuiHumanService } from '../../application/services/gui/WorkspaceGuiHumanService.js';
import { WorkspaceGuiSocketOwnerAuthorization } from '../../application/services/gui/WorkspaceGuiSocketOwnerAuthorization.js';
import type { WorkspaceGuiDeliveryAuthorization } from '../../../../shared/application/services/workspaces/desktop/WorkspaceGuiDeliveryAuthorization.js';
import { DesktopViewProvider, HttpsDesktopViewProvider } from '../api/desktop/WorkspaceDesktopVideoResponse.js';
import { HttpsDesktopVideoTransport } from '../runners/HttpsDesktopVideoTransport.js';
import { LiveKitDesktopViewProvider } from '../api/desktop/LiveKitDesktopViewProvider.js';
import { DesktopLiveKitRooms } from '../api/desktop/DesktopLiveKitRooms.js';
import { DesktopStreamingConfig, desktopRoomConnection } from '../../../../config/DesktopStreamingConfig.js';
import { WorkspaceGuiController } from '../api/desktop/WorkspaceGuiController.js';
import { Container } from 'inversify';
import { WorkspaceRunAppService } from '../../../../shared/application/services/workspaces/WorkspaceRunAppService.js';
import { WorkspaceRunAppServiceImpl } from '../../application/services/WorkspaceRunAppServiceImpl.js';
import { WorkspaceTypes } from './types.js';
import { KnexWorkspaceRunDao } from '../persistence/dao/knex/KnexWorkspaceRunDao.js';
import { WorkspaceRunRepositoryImpl } from '../persistence/repositories/WorkspaceRunRepositoryImpl.js';
import { WorkspaceRunDao } from '../persistence/dao/WorkspaceRunDao.js';
import { WorkspaceRunRepository } from '../../domain/ports/repositories/WorkspaceRunRepository.js';
import { WorkspacesController } from '../api/WorkspacesController.js';
import { WorkspacesRouter } from '../api/WorkspacesRouter.js';
import { WorkspaceRunnerProviderService } from '../../domain/ports/providers/WorkspaceRunnerProviderService.js';
import { DockerWorkspaceRunnerProviderService } from '../providers/docker/DockerWorkspaceRunnerProviderService.js';
import { ConfigService } from '@gaia-framework/config';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import { parseWorkspaceRunnerProvider } from '../../../../shared/domain/models/workspaces/WorkspaceRun.js';
import type { WorkspaceExecutionProfiles } from '../../domain/ports/providers/WorkspaceExecutionProfiles.js';
import { createWorkspaceExecutionProfiles } from '../providers/WorkspaceExecutionProfileConfig.js';
import { ProfiledWorkspaceRunnerProviderService } from '../providers/ProfiledWorkspaceRunnerProviderService.js';
import { WorkspaceProviderAdapterResolver } from '../providers/WorkspaceProviderAdapterResolver.js';
import { KubernetesWorkspaceRunnerProviderService } from '../providers/kubernetes/KubernetesWorkspaceRunnerProviderService.js';
import { KubernetesComputerComputeProvider } from '../providers/kubernetes/KubernetesComputerComputeProvider.js';
import type { WorkspaceGitCredentialAppService } from '../../application/services/WorkspaceGitCredentialAppService.js';
import { WorkspaceGitCredentialAppServiceImpl } from '../../application/services/WorkspaceGitCredentialAppServiceImpl.js';
import type { WorkspaceGitCommitPolicyAppService } from '../../application/services/WorkspaceGitCommitPolicyAppService.js';
import { WorkspaceGitCommitPolicyAppServiceImpl } from '../../application/services/WorkspaceGitCommitPolicyAppServiceImpl.js';
import type { WorkspaceArtifactAppService } from '../../application/services/WorkspaceArtifactAppService.js';
import { WorkspaceArtifactAppServiceImpl } from '../../application/services/WorkspaceArtifactAppServiceImpl.js';
import type { RunArtifactAttachmentProvider } from '../../../../shared/application/services/runs/RunArtifactAttachmentProvider.js';
import { WorkspaceRunArtifactAttachmentProvider } from '../../application/services/WorkspaceRunArtifactAttachmentProvider.js';
import { SharedTypes } from '../../../../shared/di/types.js';
import { DurableWorkspaceService } from '../../application/services/DurableWorkspaceService.js';
import { WorkspaceCommandRecoveryService } from '../../application/services/WorkspaceCommandRecoveryService.js';
import { KnexDurableWorkspaceRepository } from '../persistence/dao/knex/KnexDurableWorkspaceRepository.js';
import { WorkspaceLifecycleController } from '../api/WorkspaceLifecycleController.js';
import { WorkspaceReconciliationMaintenanceTask } from '../maintenance/WorkspaceReconciliationMaintenanceTask.js';
import { ComputerAppServiceImpl } from '../../application/services/computers/ComputerAppServiceImpl.js';
import { KnexComputerRepository } from '../persistence/repositories/KnexComputerRepository.js';
import { LocalComputerComputeProvider } from '../providers/docker/LocalComputerComputeProvider.js';
import { ComputersController } from '../api/computers/ComputersController.js';
import { ComputersRouter } from '../api/computers/ComputersRouter.js';
import type { ComputerRepository } from '../../domain/ports/repositories/ComputerRepository.js';
import type { MachineConnectionService } from '../../application/services/machines/MachineConnectionService.js';
import { MachineTypes } from './machineTypes.js';
import { ProfiledComputerComputeProvider } from '../providers/ProfiledComputerComputeProvider.js';
import type { ComputerComputeProvider } from '../../domain/ports/providers/computers/ComputerComputeProvider.js';
import type { WorkspaceExecutionProfile } from '../../../../shared/domain/models/workspaces/WorkspaceExecutionPlacement.js';

import { HostedGuestEnrollmentController } from '../api/machines/HostedGuestEnrollmentController.js';
import { HostedGuestEnrollmentService } from '../../application/services/computers/HostedGuestEnrollmentService.js';
import { KnexHostedGuestEnrollmentRepository } from '../persistence/repositories/hosted/KnexHostedGuestEnrollmentRepository.js';
import { AzureGuestIdentityVerifier } from '../providers/azure/AzureGuestIdentityVerifier.js';
import { AzureHostedComputersSchema, hostedSizePolicies } from '../../../../config/AzureHostedComputersConfig.js';
import { HostedComputerComputeProvider } from '../../application/services/computers/HostedComputerComputeProvider.js';
import { HostedComputerMaintenanceTask } from '../maintenance/HostedComputerMaintenanceTask.js';
import { KnexHostedComputerAllocationRepository } from '../persistence/repositories/hosted/KnexHostedComputerAllocationRepository.js';
import { KnexHostedWorkspaceClaimGate } from '../persistence/repositories/hosted/KnexHostedWorkspaceClaimGate.js';
import { AzureHostedComputerCloud } from '../providers/azure/AzureHostedComputerCloud.js';
import { hostedAzureCredential, HostedAzureResourceManager } from '../providers/azure/HostedAzureResourceManager.js';

export function registerWorkspacesModule(container: Container) {
  container.bind<WorkspaceGuiDeliveryAuthorization>(SharedTypes.WorkspaceGuiDeliveryAuthorization).toDynamicValue(() =>
    new WorkspaceGuiSocketOwnerAuthorization(
      () => container.get<WorkspaceRunAppService>(SharedTypes.WorkspaceRunAppService),
      container.get(SharedTypes.RunLifecycleLookup), container.get(WorkspaceTypes.WorkspaceGuiControlRepository),
      container.get(SharedTypes.HumanAuthorizationSessionLookup),
      run => container.get<DurableWorkspaceService>(WorkspaceTypes.DurableWorkspaceService).classifyGuiDelivery(run),
    )).inSingletonScope();
  container.bind(WorkspaceTypes.WorkspaceGuiControlRepository).toDynamicValue(() =>
    new KnexWorkspaceGuiControlRepository(container.get(SharedTypes.KnexClient), container.get(WorkspaceTypes.WorkspaceExecutionProfiles))).inSingletonScope();
  container.bind(WorkspaceTypes.WorkspaceGuiTerminalReceiptReader).toDynamicValue(() =>
    new RoutedWorkspaceGuiTerminalReceiptReader(container.get(SharedTypes.WorkspaceRunAppService),
      container.get(SharedTypes.RunLifecycleLookup), container.get(SharedTypes.WorkspaceRunnerInvocationRouter))).inSingletonScope();
  container.bind(WorkspaceGuiControlService).toDynamicValue(() => new WorkspaceGuiControlService(
    container.get(SharedTypes.WorkspaceRunAppService), container.get(SharedTypes.RunLifecycleLookup),
    container.get(WorkspaceTypes.WorkspaceGuiControlRepository), container.get(WorkspaceTypes.WorkspaceGuiTerminalReceiptReader),
    container.get(SharedTypes.HumanAuthorizationSessionLookup))).inSingletonScope();
  container.bind(WorkspaceGuiInputDispatcher).toDynamicValue(() => new WorkspaceGuiInputDispatcher(
    container.get(WorkspaceGuiControlService), container.get(SharedTypes.WorkspaceRunnerInvocationRouter),
    container.get(WorkspaceTypes.WorkspaceGuiTerminalReceiptReader))).inSingletonScope();
  container.bind<WorkspaceGuiAppService>(SharedTypes.WorkspaceGuiAppService).toService(WorkspaceGuiInputDispatcher);
  container.bind(DesktopInputServiceFactory).toConstantValue(() => container.get(WorkspaceGuiHumanService));
  container.bind(WorkspaceGuiHumanService).toDynamicValue(() => new WorkspaceGuiHumanService(
    container.get(SharedTypes.WorkspaceRunAppService), container.get(SharedTypes.HumanAuthorizationSessionLookup),
    container.get(WorkspaceGuiControlService), container.get(WorkspaceGuiInputDispatcher),
    container.get(WorkspaceTypes.WorkspaceExecutionProfiles), async (id, owner) => {
      const computer = await container.get<ComputerRepository>(WorkspaceTypes.ComputerRepository).findOwned(id, owner);
      if (!computer || !container.isBound(MachineTypes.ConnectionService)) return [];
      const connection = await container.get<MachineConnectionService>(MachineTypes.ConnectionService).findFresh(computer, 35_000);
      return connection?.capacity?.workspacePerformance ?? [];
    })).inSingletonScope();
  container.bind(WorkspaceGuiController).toSelf().inSingletonScope();
  // Recovery is constructed inside WorkspaceRunAppService; resolve the GUI dependency only when recovery is invoked.
  container.bind<() => WorkspaceGuiAppService>(SharedTypes.WorkspaceGuiAppServiceFactory)
    .toConstantValue(() => container.get<WorkspaceGuiAppService>(SharedTypes.WorkspaceGuiAppService));
  container.bind(WorkspaceTypes.ComputerRepository).to(KnexComputerRepository).inSingletonScope();
  const configService = container.get<ConfigService>(CoreTypes.ConfigService);
  const distributed = configService.getOptionalString('runtime.deploymentMode') === 'distributed';
  const streaming = DesktopStreamingConfig.optional().parse(configService.getOptional('workspace-execution.desktopStreaming'));
  if (streaming?.provider !== 'disabled') {
    container.bind(DesktopViewProvider).toDynamicValue(() => {
      const transport = container.get<DesktopVideoTransport>(SharedTypes.DesktopVideoTransport);
      if (streaming?.provider === 'livekit') {
        const connection = desktopRoomConnection(streaming, configService.getOptional('realtimeMedia'), configService.getOptional('voiceMedia'));
        return new LiveKitDesktopViewProvider(transport, new DesktopLiveKitRooms(connection));
      }
      return new HttpsDesktopViewProvider(transport);
    }).inSingletonScope();
    container.bind(SharedTypes.DesktopVideoTransport).toDynamicValue(() => new HttpsDesktopVideoTransport(
      configService.getString('runtime.routing.provider') === 'redis' ? container.get(CoreTypes.RedisClientManager) : undefined,
      streaming?.provider === 'livekit' ? 'livekit' : 'https', streaming?.provider === 'livekit' ? streaming.profileIds : undefined)).inSingletonScope();
  }
  const hosted = AzureHostedComputersSchema.optional().parse(configService.getOptional('workspace-execution.hostedAzure'));
  const sizes = hosted ? hostedSizePolicies(hosted) : [];
  if (hosted) {
    container.bind(SharedTypes.WorkspaceToolClaimGate).toDynamicValue(() => new KnexHostedWorkspaceClaimGate(
      container.get<WorkspaceExecutionProfiles>(WorkspaceTypes.WorkspaceExecutionProfiles))).inSingletonScope();
    container.bind(HostedGuestEnrollmentController).toDynamicValue(() => {
      const registry = container.get<WorkspaceExecutionProfiles>(WorkspaceTypes.WorkspaceExecutionProfiles);
      const revisions = new Map(sizes.map(size => [size.profileId, registry.resolveAdmission(size.profileId).revision]));
      const scope = '/subscriptions/' + hosted.subscriptionId + '/resourceGroups/' + hosted.resourceGroup;
      return new HostedGuestEnrollmentController(new HostedGuestEnrollmentService(new AzureGuestIdentityVerifier(hosted.tenantId, hosted.guestAudience),
        new KnexHostedGuestEnrollmentRepository(container.get(SharedTypes.KnexClient), scope, revisions),
        hosted.guestReleaseSha256, configService.getOptionalNumber('workspace-machines.enrollmentSeconds') ?? 300));
    }).inSingletonScope();
    container.bind(KnexHostedComputerAllocationRepository).toDynamicValue(() =>
      new KnexHostedComputerAllocationRepository(container.get(SharedTypes.KnexClient))).inSingletonScope();
    for (const size of sizes) {
      container.bind(HostedComputerComputeProvider).toDynamicValue(() => new HostedComputerComputeProvider(
        container.get(KnexHostedComputerAllocationRepository),
        new AzureHostedComputerCloud(size, new HostedAzureResourceManager(hostedAzureCredential(size))),
        () => container.get(MachineTypes.ComputerComputeProvider), size,
      )).inSingletonScope().whenNamed(size.profileId);
      container.bind(HostedComputerMaintenanceTask).toDynamicValue(() => new HostedComputerMaintenanceTask(
        container.get<WorkspaceExecutionProfiles>(WorkspaceTypes.WorkspaceExecutionProfiles).resolveAdmission(size.profileId),
        container.get(KnexHostedComputerAllocationRepository), container.get(SharedTypes.ComputerAppService), size.idleDeallocateMinutes,
        size.profileId === hosted.profileId ? undefined : size.profileId)).inSingletonScope();
    }
  }
  container.bind(LocalComputerComputeProvider).toSelf().inSingletonScope();
  container.bind<ComputerComputeProvider>(WorkspaceTypes.ComputerComputeProvider).toDynamicValue(() =>
    new ProfiledComputerComputeProvider(container.get(WorkspaceTypes.WorkspaceExecutionProfiles), computer => {
      if (computer.placement.provider === 'kubernetes') {
        const profiles = container.get<WorkspaceExecutionProfiles>(WorkspaceTypes.WorkspaceExecutionProfiles);
        const policy = profiles.resolvePlacement(computer.placement).kubernetes;
        if (!policy) throw new Error('Kubernetes workspace policy is unavailable');
        return new KubernetesComputerComputeProvider(policy);
      }
      if (distributed && computer.placement.provider === 'docker') throw new Error('Backend-host Docker is unavailable in distributed mode');
      return container.get(LocalComputerComputeProvider);
    }, () => {
      if (!container.isBound(MachineTypes.ComputerComputeProvider)) throw new Error('Machine execution adapter is not mounted');
      return container.get(MachineTypes.ComputerComputeProvider);
    }, id => container.get(HostedComputerComputeProvider, { name: id }))).inSingletonScope();
  container.bind(SharedTypes.ComputerAppService).to(ComputerAppServiceImpl).inSingletonScope();
  container.bind(ComputersController).toSelf().inSingletonScope();
  container.bind(ComputersRouter).toSelf().inSingletonScope();
  container.bind(WorkspaceTypes.DurableWorkspaceService).to(DurableWorkspaceService).inSingletonScope();
  container.bind(WorkspaceTypes.WorkspaceCommandRecoveryService).to(WorkspaceCommandRecoveryService).inSingletonScope();
  container.bind(WorkspaceTypes.DurableWorkspaceRepository).to(KnexDurableWorkspaceRepository).inSingletonScope();
  container.bind(WorkspaceTypes.WorkspaceLifecycleController).to(WorkspaceLifecycleController).inSingletonScope();
  container.bind(WorkspaceTypes.WorkspaceReconciliationMaintenanceTask).to(WorkspaceReconciliationMaintenanceTask).inSingletonScope();

  const workspaceRunnerProvider = parseWorkspaceRunnerProvider(
    configService.getOptionalString('workspace-executor.provider') ?? 'docker',
  );
  container.bind(DockerWorkspaceRunnerProviderService).toSelf().inSingletonScope();
  container.bind<WorkspaceExecutionProfiles>(WorkspaceTypes.WorkspaceExecutionProfiles)
    .toConstantValue(createWorkspaceExecutionProfiles(configService));
  const adapters = new WorkspaceProviderAdapterResolver({
    ...(distributed ? {} : { docker: () => container.get(DockerWorkspaceRunnerProviderService) }),
  }, profile => {
    if (!container.isBound(MachineTypes.RunnerProviderFactory)) throw new Error('Machine execution adapter is not mounted');
    return container.get<(saved: WorkspaceExecutionProfile) => WorkspaceRunnerProviderService>(MachineTypes.RunnerProviderFactory)(profile);
  }, profile => {
    if (!profile.kubernetes) throw new Error('Kubernetes workspace policy is unavailable');
    return new KubernetesWorkspaceRunnerProviderService(profile.kubernetes,
      configService.getOptionalString('workspace-executor.image') ?? 'gaia-workspace-executor:latest');
  });
  container.bind<WorkspaceRunnerProviderService>(WorkspaceTypes.WorkspaceRunnerProviderService)
    .toDynamicValue(() => new ProfiledWorkspaceRunnerProviderService(
      container.get(WorkspaceTypes.WorkspaceExecutionProfiles), workspaceRunnerProvider,
      (provider, profile) => adapters.resolve(provider, profile),
    )).inSingletonScope();

  container.bind<WorkspaceRunAppService>(WorkspaceTypes.WorkspaceRunAppService).to(WorkspaceRunAppServiceImpl).inSingletonScope();
  container.bind<WorkspaceRunRepository>(WorkspaceTypes.WorkspaceRunRepository).to(WorkspaceRunRepositoryImpl).inSingletonScope();
  container.bind<WorkspaceRunDao>(WorkspaceTypes.WorkspaceRunDao).to(KnexWorkspaceRunDao).inSingletonScope();
  container.bind<WorkspaceGitCredentialAppService>(WorkspaceTypes.WorkspaceGitCredentialAppService).to(WorkspaceGitCredentialAppServiceImpl).inSingletonScope();
  container.bind<WorkspaceGitCommitPolicyAppService>(WorkspaceTypes.WorkspaceGitCommitPolicyAppService).to(WorkspaceGitCommitPolicyAppServiceImpl).inSingletonScope();
  container.bind<WorkspaceArtifactAppService>(WorkspaceTypes.WorkspaceArtifactAppService).to(WorkspaceArtifactAppServiceImpl).inSingletonScope();
  container.bind<RunArtifactAttachmentProvider>(SharedTypes.RunArtifactAttachmentProvider).to(WorkspaceRunArtifactAttachmentProvider).inSingletonScope();

  container.bind<WorkspacesController>(WorkspaceTypes.WorkspacesController).to(WorkspacesController).inSingletonScope();
  container.bind<WorkspacesRouter>(WorkspaceTypes.WorkspacesRouter).to(WorkspacesRouter).inSingletonScope();
}
