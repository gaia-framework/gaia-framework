import Docker from 'dockerode';
import type { WorkspaceDockerClient } from '../../../../src/modules/workspaces/infrastructure/providers/docker/DockerWorkspaceRunnerProviderService.js';

/** Label only this process's fixture resources; the production adapter keeps its defaults. */
export function workspaceQualificationDocker(attemptId: string): WorkspaceDockerClient {
  const docker = new Docker();
  const labels = { 'gaia.qualification': 'workspace-computers', 'gaia.qualification.attempt': attemptId };
  return {
    createContainer: options => docker.createContainer({ ...options, Labels: { ...options.Labels, ...labels } }),
    createVolume: options => docker.createVolume({ ...options, Labels: { ...options.Labels, ...labels } }),
    listContainers: options => docker.listContainers(options),
    getContainer: id => docker.getContainer(id),
    getVolume: id => docker.getVolume(id),
    getImage: id => docker.getImage(id),
  };
}
