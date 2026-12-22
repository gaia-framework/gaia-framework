import type { GoogleOperation } from './google/GoogleIntegrationService.js';
import type { MicrosoftOperation } from './microsoft/MicrosoftIntegrationService.js';

const classification: Record<GoogleOperation | MicrosoftOperation, 'read' | 'send'> = {
  'gmail.search': 'read',
  'gmail.message': 'read',
  'gmail.thread': 'read',
  'gmail.attachment': 'read',
  'gmail.send': 'send',
  'drive.search': 'read',
  'drive.metadata': 'read',
  'drive.read': 'read',
  'drive.download': 'read',
  'outlook.search': 'read',
  'outlook.message': 'read',
  'outlook.conversation': 'read',
  'outlook.attachment': 'read',
  'outlook.send': 'send',
  'onedrive.browse': 'read',
  'onedrive.search': 'read',
  'onedrive.metadata': 'read',
  'onedrive.read': 'read',
  'onedrive.download': 'read',
};

/** The legacy read path cannot accept a new mutation, including at runtime. */
export function requireWorkspaceRead<T extends GoogleOperation | MicrosoftOperation>(operation: T): T {
  if (classification[operation] !== 'read') throw new TypeError('Unsupported workspace read.');

  return operation;
}
