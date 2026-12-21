import { AppError } from '../../../../../shared/types/errorTypes.js';
import type { DeskInput, DeskSearch } from '../../../domain/models/Desk.js';
import type { GoogleCapability } from '../../../../../shared/integrations/google/GoogleIntegrationService.js';
import type { MicrosoftCapability } from '../../../../../shared/integrations/microsoft/MicrosoftIntegrationService.js';

type Permission = GoogleCapability | MicrosoftCapability;

const writeControls: Record<DeskInput['kind'], string | null> = {
  contact: 'contactWrites',
  draft: 'mailDrafts',
  send: 'mailSend',
  organize: 'mailOrganization',
  document: 'fileCreation',
  folder: 'fileCreation',
  edit: 'fileChanges',
  copy: 'fileChanges',
  rename: 'fileChanges',
  move: 'fileChanges',
  summary: null,
  compare: null,
};

export function requireDeskWrite(input: DeskInput, enabled: (setting: string) => boolean) {
  const control = writeControls[input.kind];
  if (input.provider === 'local' || control === null) return;
  if (!control || !enabled('integrations.desk.' + control))
    throw new AppError(403, 'This connected action is disabled on this server.', { code: 'desk_action_disabled' });
}

const allowed: Record<DeskInput['kind'], string[]> = {
  contact: ['email', 'phone', 'alias', 'otherEmails', 'importantDate', 'relationship', 'recipientSources', 'resourceId', 'version'],
  draft: ['body', 'to', 'cc', 'bcc', 'recipientSources', 'attachmentId', 'resourceId', 'version'],
  send: ['body', 'to', 'cc', 'bcc', 'recipientSources', 'attachmentId', 'resourceId', 'version'],
  document: ['body', 'format', 'destinationId', 'sourceDocumentId', 'replySubject', 'replyBody'],
  folder: ['destinationId'],
  edit: ['body', 'resourceId', 'version'],
  rename: ['resourceId', 'version'],
  copy: ['resourceId', 'version', 'destinationId'],
  move: ['resourceId', 'version', 'destinationId'],
  organize: ['ids', 'action', 'destinationId'],
  summary: ['ids'],
  compare: ['ids'],
};

function check(condition: unknown, message: string) {
  if (!condition) throw new AppError(400, message);
}

function checkOrganization(input: DeskInput) {
  check(input.action, 'Choose an action.');
  if (input.action === 'label' || input.action === 'unlabel') {
    check(input.provider === 'google' && /^Label_\d+$/.test(input.destinationId ?? ''), 'Choose a custom Gmail label.');
  } else if (input.action === 'move') {
    check(input.provider === 'microsoft' && input.destinationId && !/^(junkemail|deleteditems|recoverableitemsdeletions)$/i.test(input.destinationId),
      'Choose a destination mail folder.');
  } else {
    check(!input.destinationId, 'This action does not accept a destination.');
  }
}

function checkContact(input: DeskInput) {
  const local = input.provider === 'local';
  check(input.email || input.phone, 'Enter an email address or phone number.');
  check(local || !(input.alias || input.relationship || input.importantDate || input.recipientSources),
    'Nicknames, relationships and dates stay private to GAIA.');
  if (input.otherEmails) {
    check(input.email, 'Choose a primary email address.');
    const emails = [input.email!, ...input.otherEmails].map(email => email.toLowerCase());
    check(new Set(emails).size === emails.length, 'Remove duplicate email addresses.');
    check(input.provider !== 'microsoft' || emails.length <= 3, 'Outlook contacts support up to three addresses.');
  }
  if (input.recipientSources) {
    const [source] = input.recipientSources;
    check(input.alias && input.recipientSources.length === 1 && source.provider !== 'local'
      && source.email === input.email && !input.otherEmails, 'Link one connected address to a private nickname.');
  }
}

export function validateDesk(input: DeskInput) {
  const { provider, kind } = input;
  const local = provider === 'local';
  const fields = ['provider', 'providerAccountId', 'kind', 'title', ...allowed[kind]];
  check(Object.keys(input).every(key => fields.includes(key)), 'Remove fields that do not belong to this action.');
  check(local ? !input.providerAccountId : input.providerAccountId, 'Choose the correct account.');
  if (local) {
    check(['contact', 'draft', 'document', 'compare'].includes(kind), 'Select a connected account.');
    check(!input.destinationId && (!input.resourceId || kind === 'contact'), 'Private items cannot target a provider.');
  }
  if (input.resourceId || ['edit', 'rename', 'move', 'copy'].includes(kind)) {
    check(input.resourceId && input.version, 'Choose the current version from search.');
  } else check(!input.version, 'Select the original item.');
  if (kind === 'contact') checkContact(input);
  if (input.replyBody !== undefined || input.replySubject !== undefined)
    check(local && input.replySubject && input.replyBody?.trim(), 'Include both the subject and message in a private document review.');
  for (const source of input.recipientSources ?? []) {
    check(kind === 'contact' || input.to?.includes(source.email), 'Review the selected contact and address.');
    check(source.provider === 'local' ? !source.providerAccountId : !!source.providerAccountId, 'Select a valid contact account.');
  }
  if (kind === 'send') check(input.to?.length && input.body?.trim(), 'Add a recipient and a message.');
  if (kind === 'document' || kind === 'edit') check(input.body?.trim(), 'Add document text.');
  if (kind === 'edit' || input.format === 'googleDoc') check(provider === 'google', 'Select Google Docs.');
  if (kind === 'copy' || kind === 'move') check(input.destinationId, 'Choose a destination folder.');
  if (['folder', 'rename', 'move', 'document', 'copy'].includes(kind)) {
    const unsafe = /[\\/:*?"<>|]/.test(input.title) || input.title.endsWith('.');
    const reserved = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(input.title);
    check(!unsafe && !reserved, 'Choose a safe name.');
  }
  if (['summary', 'organize', 'compare'].includes(kind)) {
    check(input.ids?.length && input.ids.length === new Set(input.ids).size, 'Select distinct items.');
  }
  if (kind === 'compare') check(input.ids?.length === 2, 'Choose exactly two documents.');
  if (kind === 'organize') checkOrganization(input);
}

export function readPermission(query: DeskSearch): Permission {
  switch (query.source) {
    case 'contacts': return 'contacts.read';
    case 'destinations':
    case 'mail': return query.provider === 'google' ? 'gmail.read' : 'outlook.read';
    case 'files': return query.provider === 'google' ? 'drive.read' : 'onedrive.read';
  }
}

export function permissions(input: DeskInput): Permission[] {
  const google = input.provider === 'google';
  const mail = google ? 'gmail.read' : 'outlook.read';
  const files = google ? 'drive.read' : 'onedrive.read';
  switch (input.kind) {
    case 'contact': return input.resourceId ? ['contacts.write', 'contacts.read'] : ['contacts.write'];
    case 'send': return input.resourceId ? [google ? 'gmail.send' : 'outlook.send', mail] : [google ? 'gmail.send' : 'outlook.send'];
    case 'draft': return input.resourceId ? [google ? 'gmail.drafts' : 'outlook.drafts', mail] : [google ? 'gmail.drafts' : 'outlook.drafts'];
    case 'summary': return [mail];
    case 'organize': return [google ? 'gmail.organize' : 'outlook.organize', mail];
    case 'compare': return [files];
    case 'folder':
    case 'document':
      if (!input.destinationId) return [google ? 'drive.create' : 'onedrive.create'];

      return google ? ['drive.create', files] : ['onedrive.write', files];
    case 'move':
    case 'rename':
    case 'edit':
    case 'copy': return [google ? 'drive.write' : 'onedrive.write', files];
  }
}
