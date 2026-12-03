import type { WorkspaceMachineCapacityAuthorityProtector, WorkspaceMachineActiveCapacityAuthorityProtector } from '../../modules/workspaces/domain/ports/providers/machines/WorkspaceMachineCapacityAuthorityProtector.js';
import { KnexPendingMachineCapacityIntentRepository } from '../../modules/workspaces/infrastructure/persistence/repositories/machines/capacity/KnexPendingMachineCapacityIntentRepository.js';
import { KnexMachineCapacityActivationRepository } from '../../modules/workspaces/infrastructure/persistence/repositories/machines/capacity/KnexMachineCapacityActivationRepository.js';
import { MachineHandoverSlots } from '../../modules/workspaces/infrastructure/api/machines/MachineHandoverSlots.js';
import type { MachineRoutedConnectionAuthority } from '../../shared/application/services/routing/MachineRoutedConnectionAuthority.js';
import type { WorkspaceMachineInvocationRouter } from '../../shared/application/services/routing/RoutedSocketInvocationRouter.js';
import { KnexRoutedInvocationMetadataStore } from '../routing/KnexRoutedInvocationMetadataStore.js';
import { KnexMachineRoutedConnectionAuthority } from '../../modules/workspaces/infrastructure/persistence/repositories/machines/connections/KnexMachineRoutedConnectionAuthority.js';
import type { Container } from 'inversify';
import type { ConfigService } from '@gaia-framework/config';
import type { Knex } from 'knex';
import { WorkspaceMachinesSchema } from '../../config/WorkspaceMachinesConfig.js';
import CoreTypes from '../../core/infrastructure/di/types.js';
import type { ToolInvocationCoordinator } from '../../core/infrastructure/ai/tools/coordinator/ToolInvocationCoordinator.js';
import { SharedTypes } from '../../shared/di/types.js';
import type { WebSocketUpgradeEndpoint } from '../../shared/interfaces/WebSocketUpgradeEndpoint.js';
import type { WorkspaceExecutionProfiles } from '../../modules/workspaces/domain/ports/providers/WorkspaceExecutionProfiles.js';
import type { WorkspaceMachineAuthorityProtector } from '../../modules/workspaces/domain/ports/providers/machines/WorkspaceMachineAuthorityProtector.js';
import { MachineAuthenticationService } from '../../modules/workspaces/application/services/machines/MachineAuthenticationService.js';
import { MachineConnectionService } from '../../modules/workspaces/application/services/machines/MachineConnectionService.js';
import { MachineCapacityRegistrationService } from '../../modules/workspaces/application/services/machines/MachineCapacityRegistrationService.js';
import { KnexMachineCapacityRegistrationRepository } from '../../modules/workspaces/infrastructure/persistence/repositories/machines/capacity/KnexMachineCapacityRegistrationRepository.js';
import { KnexMachineInitialArmDispositionRepository } from '../../modules/workspaces/infrastructure/persistence/repositories/machines/capacity/KnexMachineInitialArmDispositionRepository.js';
import { WorkspaceMachineOperationService } from '../../modules/workspaces/application/services/machines/WorkspaceMachineOperationService.js';
import { ProfileMachineEnrollmentAuthorizer } from '../../modules/workspaces/application/services/machines/ProfileMachineEnrollmentAuthorizer.js';
import { KnexMachineIdentityRepository } from '../../modules/workspaces/infrastructure/persistence/repositories/machines/KnexMachineIdentityRepository.js';
import { KnexMachineConnectionRepository } from '../../modules/workspaces/infrastructure/persistence/repositories/machines/connections/KnexMachineConnectionRepository.js';
import { KnexWorkspaceMachineOperationRepository } from '../../modules/workspaces/infrastructure/persistence/repositories/machines/KnexWorkspaceMachineOperationRepository.js';
import { AesWorkspaceMachineAuthorityProtector } from '../../modules/workspaces/infrastructure/security/machines/AesWorkspaceMachineAuthorityProtector.js';
import { Ed25519MachineProofVerifier } from '../../modules/workspaces/infrastructure/security/machines/Ed25519MachineProofVerifier.js';
import { MachineAdministrationController } from '../../modules/workspaces/infrastructure/api/machines/MachineAdministrationController.js';
import { MachineAdministrationRouter } from '../../modules/workspaces/infrastructure/api/machines/MachineAdministrationRouter.js';
import { MachineManagementRuntime } from '../../modules/workspaces/infrastructure/api/machines/MachineManagementRuntime.js';
import { createMachineManagementGateway } from '../../modules/workspaces/infrastructure/api/machines/createMachineManagementGateway.js';
import { MachineTypes } from '../../modules/workspaces/infrastructure/di/machineTypes.js';
import { WorkspaceTypes } from '../../modules/workspaces/infrastructure/di/types.js';
import { MachineComputerConnectionResolver } from '../../modules/workspaces/application/services/machines/MachineComputerConnectionResolver.js';
import { MachineComputerComputeProvider } from '../../modules/workspaces/application/services/machines/MachineComputerComputeProvider.js';
import { MachineWorkspaceControlService } from '../../modules/workspaces/application/services/machines/MachineWorkspaceControlService.js';
import { RoutedMachineOperationDelivery } from '../../modules/workspaces/infrastructure/providers/machine/RoutedMachineOperationDelivery.js';
import { MachineWorkspaceRunnerProviderService } from '../../modules/workspaces/infrastructure/providers/machine/MachineWorkspaceRunnerProviderService.js';
import type { WorkspaceExecutionProfile } from '../../shared/domain/models/workspaces/WorkspaceExecutionPlacement.js';

export function registerWorkspaceMachineManagement(container: Container, config: ConfigService, hostsApi: boolean): void {
  const settings = WorkspaceMachinesSchema.parse(config.getOptional('workspace-machines') ?? {});
  const profiles = container.get<WorkspaceExecutionProfiles>(WorkspaceTypes.WorkspaceExecutionProfiles);
  if (!settings.enabled) {
    if (profiles.list().some(profile => profile.machine)) throw new Error('Machine profiles require opt-in machine management');
    return;
  }
  if (settings.authorityKey === config.getOptionalString('workspace-executor.jwtSecret')) throw new Error('Machine authority requires a separate encryption key');
  const initialNativeCapacity = settings.initialNativeCapacity?.enabled === true;
  if (initialNativeCapacity && (config.getString('database.type') !== 'pg' || config.getString('runtime.routing.provider') !== 'redis'
    || !config.getBoolean('cache.redis.enabled'))) throw new Error('Initial native capacity requires PostgreSQL and Redis physical routing');
  const initialSlots = initialNativeCapacity ? new MachineHandoverSlots() : undefined;
  const initialRoutes = initialNativeCapacity ? new KnexMachineRoutedConnectionAuthority(container.get<Knex>(SharedTypes.KnexClient)) : undefined;
  if (initialRoutes) {
    // Workers must resolve the same SQL F/R authority even though they host no WebSocket listener.
    const router = container.get<WorkspaceMachineInvocationRouter>(SharedTypes.WorkspaceMachineInvocationRouter);
    if (!router.machineSlots) throw new Error('Initial native physical routing is unavailable');
    router.machineSlots.bindMachineAuthority(initialRoutes);
    router.machineSlots.bindMachineMetadata(new KnexRoutedInvocationMetadataStore(container.get<Knex>(SharedTypes.KnexClient), 'workspace_machine_routed_invocations'));
  }
  const audience = settings.audience!, authorityKey = settings.authorityKey!;
  container.bind(MachineTypes.SecurityPolicy).toConstantValue({ audience,
    enrollmentSeconds: settings.enrollmentSeconds, credentialSeconds: settings.credentialSeconds });
  container.bind(MachineTypes.IdentityRepository).to(KnexMachineIdentityRepository).inSingletonScope();
  container.bind(MachineTypes.ProofVerifier).to(Ed25519MachineProofVerifier).inSingletonScope();
  container.bind(MachineTypes.EnrollmentAuthorizer).toConstantValue(new ProfileMachineEnrollmentAuthorizer(profiles));
  container.bind(MachineTypes.AuthenticationService).to(MachineAuthenticationService).inSingletonScope();
  container.bind<MachineConnectionService>(MachineTypes.ConnectionService).toDynamicValue(() =>
    new MachineConnectionService(new KnexMachineConnectionRepository(container.get<Knex>(SharedTypes.KnexClient), initialSlots))).inSingletonScope();
  container.bind<WorkspaceMachineAuthorityProtector>(MachineTypes.AuthorityProtector).toDynamicValue(() => {
    const key = Buffer.from(authorityKey, 'base64');
    try { return new AesWorkspaceMachineAuthorityProtector(key); }
    finally { key.fill(0); }
  }).inSingletonScope();
  container.bind<WorkspaceMachineOperationService>(MachineTypes.OperationService).toDynamicValue(() => {
    const repository = new KnexWorkspaceMachineOperationRepository(container.get<Knex>(SharedTypes.KnexClient));
    const protector = container.get<WorkspaceMachineAuthorityProtector & WorkspaceMachineCapacityAuthorityProtector & WorkspaceMachineActiveCapacityAuthorityProtector>(MachineTypes.AuthorityProtector);
    const intents = initialNativeCapacity ? new KnexPendingMachineCapacityIntentRepository(container.get<Knex>(SharedTypes.KnexClient), protector, protector) : undefined;
    return new WorkspaceMachineOperationService(repository, protector, repository, intents, intents, repository, protector);
  }).inSingletonScope();
  container.bind<MachineCapacityRegistrationService>(MachineTypes.CapacityRegistrationService).toDynamicValue(() =>
    new MachineCapacityRegistrationService(container.get(WorkspaceTypes.ComputerRepository), profiles,
      new KnexMachineCapacityRegistrationRepository(container.get<Knex>(SharedTypes.KnexClient)),
      initialNativeCapacity ? new KnexMachineInitialArmDispositionRepository(container.get<Knex>(SharedTypes.KnexClient)) : undefined)).inSingletonScope();
  registerExecution(container, config, settings.callbackCaPem, initialNativeCapacity);
  if (hostsApi) registerApi(container, audience, initialSlots, initialRoutes);
}

function registerExecution(container: Container, config: ConfigService, caPem?: string, initialNativeCapacity = false): void {
  container.bind<MachineComputerConnectionResolver>(MachineTypes.ComputerConnectionResolver).toDynamicValue(() => new MachineComputerConnectionResolver(
    container.get(WorkspaceTypes.WorkspaceExecutionProfiles), container.get(MachineTypes.IdentityRepository), container.get(MachineTypes.ConnectionService), initialNativeCapacity ? new KnexMachineCapacityActivationRepository(container.get<Knex>(SharedTypes.KnexClient)) : undefined)).inSingletonScope();
  container.bind(MachineTypes.ComputerComputeProvider).toDynamicValue(() => new MachineComputerComputeProvider(container.get(MachineTypes.ComputerConnectionResolver))).inSingletonScope();
  container.bind<MachineWorkspaceControlService>(MachineTypes.ControlService).toDynamicValue(() => new MachineWorkspaceControlService(
    container.get(WorkspaceTypes.WorkspaceRunRepository), container.get(WorkspaceTypes.ComputerRepository), container.get(MachineTypes.ComputerConnectionResolver),
    container.get(MachineTypes.OperationService), new RoutedMachineOperationDelivery(container.get(SharedTypes.WorkspaceMachineInvocationRouter)))).inSingletonScope();
  container.bind(MachineTypes.RunnerProviderFactory).toConstantValue((profile: WorkspaceExecutionProfile) => new MachineWorkspaceRunnerProviderService(
    profile, container.get(MachineTypes.ControlService), config.getOptionalString('workspace-executor.image') ?? 'gaia-workspace-executor:latest', caPem,
    config.getOptionalString('workspace-executor.guiImage')));
}

function registerApi(container: Container, audience: string, slots?: MachineHandoverSlots, routes?: MachineRoutedConnectionAuthority): void {
  container.bind<MachineManagementRuntime>(MachineTypes.GatewayRuntime).toDynamicValue(() => {
    const coordinator = container.get<ToolInvocationCoordinator>(CoreTypes.ToolInvocationCoordinator);
    const { gateway, bridge } = createMachineManagementGateway({ audience,
      ...(slots ? { initialNativeCapacity: { enabled: true as const, database: container.get<Knex>(SharedTypes.KnexClient), slots, routes } } : {}),
      auth: container.get(MachineTypes.AuthenticationService), connections: container.get(MachineTypes.ConnectionService),
      registrations: container.get<MachineCapacityRegistrationService>(MachineTypes.CapacityRegistrationService),
      operations: container.get(MachineTypes.OperationService), router: container.get(SharedTypes.WorkspaceMachineInvocationRouter),
      replies: { resolve: (id, observation, connectionId) => coordinator.settle(id, true, observation, 'workspace-machine', connectionId),
        reject: (id, connectionId) => coordinator.settle(id, false, new Error('Machine delivery failed'), 'workspace-machine', connectionId) },
    });
    return new MachineManagementRuntime(gateway, bridge);
  }).inSingletonScope();
  container.bind<WebSocketUpgradeEndpoint>(SharedTypes.MachineWebSocketUpgradeEndpoint)
    .toDynamicValue(() => container.get<MachineManagementRuntime>(MachineTypes.GatewayRuntime)).inSingletonScope();
  container.bind(MachineAdministrationController).toSelf().inSingletonScope();
  container.bind(MachineAdministrationRouter).toSelf().inSingletonScope();
}
