import type { Computer, PersonalComputerOffer } from '@gaia-framework/browser-sdk';

function computerStorage(resources: NonNullable<Computer['resources']>): string | undefined {
  if (resources.dataDisk) {
    const { sizeGiB, sku } = resources.dataDisk;
    const kind = sku === 'Premium_LRS' ? 'Premium SSD' : 'Standard SSD';
    return `${sizeGiB} GiB ${kind} storage`;
  }
  if (resources.workspaceStorageGiB) return `${resources.workspaceStorageGiB} GiB retained per workspace`;
}

export function computerResources(resources: Computer['resources']): string | undefined {
  if (!resources) return undefined;
  const vm = resources.hardware && `VM: ${resources.hardware.vcpus} vCPU · ${resources.hardware.memoryGiB} GiB`;
  const mib = resources.workspaceMemoryBytes / 2 ** 20;
  const memory = mib >= 1024 ? (mib / 1024).toLocaleString(undefined, { maximumFractionDigits: 2 }) + ' GiB' : Math.round(mib) + ' MiB';
  const storage = computerStorage(resources);
  return [vm ?? resources.vmSize, `Per workspace: ${resources.workspaceCpuMillis / 1000} vCPU · ${memory}`, storage].filter(Boolean).join(' / ');
}

export function computerOfferDetail(offer: PersonalComputerOffer) {
  return [computerResources(offer.resources), offer.costEstimate].filter(Boolean).join(' · ');
}
