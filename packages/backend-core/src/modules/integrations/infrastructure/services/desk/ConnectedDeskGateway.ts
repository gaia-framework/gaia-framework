import { inject, injectable } from 'inversify';
import { IntegrationTypes } from '../../di/types.js';
import type { DeskGateway, DeskContext } from '../../../application/ports/providers/DeskGateway.js';
import type { GoogleMailComposer } from '../../../application/ports/providers/GoogleMailComposer.js';
import type { DeskSearch } from '../../../domain/models/Desk.js';
import { DeskHttp, unsupported } from './DeskHttp.js';
import { applyContact, contactPreview, findPeople, readContact } from './DeskContacts.js';
import { applyFiles, findFiles, previewFiles } from './DeskFiles.js';
import { organize } from './DeskMailChanges.js';
import { destinations } from './DeskMailDestinations.js';
import { originalMessageLink } from './OriginalMessageLink.js';
import { findMail } from './DeskMailSources.js';
import { applyMail, checkDraft, previewMail } from './DeskMail.js';

@injectable()
export class ConnectedDeskGateway implements DeskGateway {
  constructor(@inject(IntegrationTypes.GoogleMailComposer) private readonly composer: GoogleMailComposer) {}

  search(token: string, query: DeskSearch) {
    const http = new DeskHttp(token);
    const google = query.provider === 'google';
    switch (query.source) {
      case 'contacts': return findPeople(http, google, query.query);
      case 'destinations': return destinations(http, google, query.query);
      case 'mail': return findMail(http, google, query.query);
      case 'files': return findFiles(http, google, query.query);
    }
  }

  messageLink(token: string, google: boolean, sender: string, messageId: string) {
    return originalMessageLink(new DeskHttp(token), google, sender, messageId);
  }

  contact(token: string, google: boolean, id: string) {
    return readContact(new DeskHttp(token), google, id);
  }

  checkDraft(token: string, input: DeskContext['input'], receipt: string) {
    return checkDraft(new DeskHttp(token), input, receipt);
  }

  inspect(context: DeskContext) {
    const http = new DeskHttp(context.token);
    switch (context.input.kind) {
      case 'contact': return contactPreview(http, context.input);
      case 'summary':
      case 'organize':
      case 'draft':
      case 'send': return previewMail(http, context.input);
      default: return previewFiles(http, context);
    }
  }

  apply(context: DeskContext, operationKey: string, authorize: () => Promise<void>, approved: string[] = []) {
    const http = new DeskHttp(context.token);
    switch (context.input.kind) {
      case 'draft':
      case 'send': return applyMail(http, context, this.composer, operationKey, authorize);
      case 'contact': return applyContact(http, context.input, authorize);
      case 'organize': return organize(http, context.input, authorize, approved);
      case 'document':
      case 'edit':
      case 'copy':
      case 'rename':
      case 'folder':
      case 'move': return applyFiles(http, context, approved, authorize);
      default: return unsupported('This operation is read-only.');
    }
  }
}
