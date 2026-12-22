import { z } from 'zod';
import { gmail, graph, type DeskHttp } from '../../../../integrations/infrastructure/services/desk/DeskHttp.js';
import type { BriefingRequest } from '../../../domain/MailBriefing.js';
import { SourceError } from '../SourceChecks.js';

const limit = 100;
const messageIds = z.array(z.object({ id: z.string().min(1).max(1024) })).max(limit);
const googlePage = z.object({
  messages: messageIds.optional(),
  nextPageToken: z.string().min(1).optional(),
  resultSizeEstimate: z.number().int().nonnegative().optional(),
});
const graphPage = z.object({
  value: messageIds,
  '@odata.nextLink': z.string().min(1).optional(),
});

function count(rows: { id: string }[], more: boolean) {
  const unread = new Set(rows.map(row => row.id)).size;
  if (unread !== rows.length) throw new SourceError('unavailable');

  return { unread, partial: more };
}

// A single bounded list request. Discard even the message IDs after counting.
// Never follow provider-supplied pagination URLs or request message content.
export async function inboxCount(http: DeskHttp, input: BriefingRequest, now: number) {
  const since = now - input.lookbackHours * 3_600_000;
  if (input.provider === 'google') {
    const query = new URLSearchParams({
      q: 'after:' + Math.floor(since / 1000) + ' before:' + (Math.floor(now / 1000) + 1),
      fields: 'messages(id),nextPageToken,resultSizeEstimate',
      maxResults: String(limit),
    });
    query.append('labelIds', 'INBOX');
    query.append('labelIds', 'UNREAD');
    const page = googlePage.parse(await http.json(gmail + '/messages?' + query));
    if (!page.messages && page.resultSizeEstimate !== 0) throw new SourceError('unavailable');

    return count(page.messages ?? [], !!page.nextPageToken);
  }
  const query = new URLSearchParams({
    $select: 'id',
    $filter: 'isRead eq false and receivedDateTime ge ' + new Date(since).toISOString()
      + ' and receivedDateTime le ' + new Date(now).toISOString(),
    $top: String(limit),
  });
  const page = graphPage.parse(await http.json(graph + '/mailFolders/inbox/messages?' + query));

  return count(page.value, !!page['@odata.nextLink']);
}
