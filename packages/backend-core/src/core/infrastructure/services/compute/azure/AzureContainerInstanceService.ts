import { ContainerInstanceManagementClient } from "@azure/arm-containerinstance";
import { randomUUID } from 'node:crypto';
import { DefaultAzureCredential } from "@azure/identity";
import { inject, injectable } from "inversify";
import { LoggerService } from "../../../../domain/ports/services/LoggerService.js";
import CoreTypes from "../../../di/types.js";
import { ConfigService } from "@gaia-framework/config";

export interface AzureContainerCreationResult {
  containerGroupName: string;
  containerName: string;
}

export interface AzureRuntimeContainerRequest {
  command: string[];
  imageName: string;
  shareName: string;
  subnetResourceId: string;
  memoryInGB: number;
  cpu: number;
  expiresAt: Date;
  abortSignal?: AbortSignal;
}

// Only the trusted image supplies these utilities. Interpreter arguments remain separate
// from the shell program, and any failed check stops before user code is loaded.
const runtimeIdentityCheck = [
  'test "$(/usr/bin/id -u):$(/usr/bin/id -g)" = 10001:10001',
  'test "$(/usr/bin/id -G)" = 10001',
  'for field in CapInh CapPrm CapEff CapAmb; do',
  '  /usr/bin/grep -Eq "^$field:[[:space:]]+0+$" "/proc/$$/status" || exit 1',
  'done',
  'exec /usr/bin/setpriv --no-new-privs -- "$@"',
].join('\n');

/**
 * Service to manage Azure Container Instances.
 * 
 * @class AzureContainerInstanceService
 */
@injectable()
export class AzureContainerInstanceService {
  private readonly containerInstanceClient: ContainerInstanceManagementClient;

  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService
  ) {
    const credential = new DefaultAzureCredential();
    this.containerInstanceClient = new ContainerInstanceManagementClient(credential, this.configService.getString('compute.azure.aci.subscriptionId'));
  }

  async executeCommandInNewContainer(request: AzureRuntimeContainerRequest): Promise<AzureContainerCreationResult> {
    const resourceGroup = this.configService.getString('compute.azure.aci.resourceGroup');
    const suffix = randomUUID().replaceAll('-', '').slice(0, 20);
    const containerGroupName = `gaia-runtime-${suffix}`;
    const containerName = `runtime-${suffix}`;

    this.loggerService.info('[RuntimeExecutor] Creating an isolated ACI container group');

    request.abortSignal?.throwIfAborted();
    try {
      const containerGroupPoller = await this.containerInstanceClient.containerGroups.beginCreateOrUpdate(
        resourceGroup,
        containerGroupName,
        {
          location: this.configService.getOptionalString('compute.azure.aci.region')?.trim() || resourceGroup.split('-').pop() || 'eastus2',
          imageRegistryCredentials: [{
            server: this.configService.getString('compute.azure.aci.registry.acrLoginServer'),
            username: this.configService.getString('compute.azure.aci.registry.acrUsername'),
            password: this.configService.getString('compute.azure.aci.registry.acrPassword'),
          }],
          containers: [{
            name: containerName,
            image: request.imageName,
            command: ['/bin/sh', '-ec', runtimeIdentityCheck, 'gaia-runtime', ...request.command],
            resources: {
              requests: {
                memoryInGB: request.memoryInGB,
                cpu: request.cpu,
              },
            },
            // Standard ACI accepts only the privileged field.
            securityContext: { privileged: false },
            volumeMounts: [{
              name: "filesharevolume",
              mountPath: "/runtime",
            }]
          }],
          volumes: [
            {
              name: "filesharevolume",
              azureFile: {
                shareName: request.shareName,
                storageAccountName: this.configService.getString('compute.azure.aci.fileShare.accountName'),
                storageAccountKey: this.configService.getString('compute.azure.aci.fileShare.accountKey'),
              },
            }
          ],
          osType: "Linux",
          restartPolicy: "Never",
          subnetIds: [{ id: request.subnetResourceId }],
          tags: {
            'gaia.execution.kind': 'runtime',
            'gaia.execution.expiresAt': request.expiresAt.toISOString(),
          },
        },
        { abortSignal: request.abortSignal },
      );

      await containerGroupPoller.pollUntilDone({ abortSignal: request.abortSignal });
    } catch (cause) {
      // A failed request or interrupted poll can still have created the named group.
      await this.deleteContainerInstance(containerGroupName).catch(() => {
        this.loggerService.warn('[RuntimeExecutor] Container group cleanup was deferred');
      });
      throw cause;
    }

    return { containerGroupName, containerName };
  }

  async waitForContainerTermination(
    containerGroupName: string,
    containerName: string,
    timeoutMs: number,
    abortSignal?: AbortSignal,
  ): Promise<number> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      abortSignal?.throwIfAborted();
      const details = await this.getContainerGroupDetails(containerGroupName);
      const state = details.containers?.find(container => container.name === containerName)?.instanceView?.currentState;
      if (state?.state === 'Terminated') return state.exitCode ?? 1;
      await new Promise(resolve => setTimeout(resolve, 1_000));
    }
    throw new Error('runtime_timeout');
  }

  async listContainerLogs(containerGroupName: string, containerName: string) {
    const resourceGroup = this.configService.getString('compute.azure.aci.resourceGroup');

    const logs = await this.containerInstanceClient.containers.listLogs(
      resourceGroup,
      containerGroupName,
      containerName
    );

    return logs.content ?? "";
  }

  async deleteContainerInstance(containerGroupName: string) {
    const resourceGroup = this.configService.getString('compute.azure.aci.resourceGroup');

    this.loggerService.info('[RuntimeExecutor] Deleting an isolated ACI container group');

    const poller = await this.containerInstanceClient.containerGroups.beginDelete(resourceGroup, containerGroupName);
    await poller.pollUntilDone();
  }

  async deleteExpiredRuntimeContainerGroups(now: Date): Promise<void> {
    const resourceGroup = this.configService.getString('compute.azure.aci.resourceGroup');
    for await (const group of this.containerInstanceClient.containerGroups.listByResourceGroup(resourceGroup)) {
      if (group.tags?.['gaia.execution.kind'] !== 'runtime') continue;
      const expiresAt = group.tags?.['gaia.execution.expiresAt'];
      if (group.name && expiresAt && Date.parse(expiresAt) <= now.getTime()) {
        await this.deleteContainerInstance(group.name);
      }
    }
  }

  getContainerGroupDetails(containerGroupName: string) {
    const resourceGroup = this.configService.getString('compute.azure.aci.resourceGroup');
    return this.containerInstanceClient.containerGroups.get(resourceGroup, containerGroupName);
  }
}
