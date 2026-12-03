import type { Computer } from '@gaia-framework/browser-sdk';

export function isComputerRecoveryRequired(computer: Computer): boolean {
  return computer.status === 'recovery_required' || computer.executionAvailability === 'recovery_required';
}

export function canSelectComputer(computer: Computer): boolean {
  if (computer.executionUnavailableReason === 'revoked') return false;
  return (computer.hosted?.provider === 'azure-vm' && ['stopped', 'starting'].includes(computer.status))
    || (computer.status === 'ready' && !isComputerRecoveryRequired(computer));
}

type DisplayStatus = Computer['status'] | 'offline' | 'revoked';

export const blockedComputerStates = {
  offline: { label: 'Computer offline', help: 'Check that the VM and its GAIA agent are running, then refresh.' },
  revoked: { label: 'Machine access revoked', help: 'Ask your operator about retained files or choose another Computer.' },
  recovery_required: { label: 'Recovery required', help: 'Give your operator the Computer ID and affected Run so they can check the agent and retained disk.' },
};

export function blockedStateMessage(state?: DisplayStatus) {
  if (state === 'offline' || state === 'revoked' || state === 'recovery_required') return blockedComputerStates[state];
}

export function computerDisplayStatus(computer: Computer): DisplayStatus {
  if (computer.executionUnavailableReason === 'revoked') return 'revoked';
  if (computer.status === 'ready' && computer.executionUnavailableReason === 'offline') return 'offline';
  return computer.status === 'ready' && isComputerRecoveryRequired(computer) ? 'recovery_required' : computer.status;
}
