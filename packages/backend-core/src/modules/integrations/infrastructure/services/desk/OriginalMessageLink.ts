import { z } from 'zod';
import { changed, type DeskHttp, gmail, graph, segment, unsupported } from './DeskHttp.js';

const outlook = new Set(['outlook.office.com', 'outlook.office365.com', 'outlook.live.com']);
const unavailable = () => unsupported('Open the message in your mailbox.');

function outlookLink(raw?: string) {
  if (!raw || !URL.canParse(raw)) return unavailable();
  const url = new URL(raw);
  if (url.protocol !== 'https:' || url.port || url.username || url.password || !outlook.has(url.hostname))
    return unavailable();

  // Accept the read views returned by Graph, never a provider login or redirect URL.
  if (/^\/mail\/deeplink\/read\/[A-Za-z0-9_+%=-]+\/?$/i.test(url.pathname))
    return url.origin + url.pathname;
  const item = url.searchParams.get('ItemID');
  if (!/^\/owa\/?$/i.test(url.pathname) || !item || url.searchParams.get('viewmodel') !== 'ReadMessageItem')
    return unavailable();

  return url.origin + '/owa/?' + new URLSearchParams({ ItemID: item, viewmodel: 'ReadMessageItem' });
}

export async function originalMessageLink(http: DeskHttp, google: boolean, sender: string, messageId: string) {
  const path = '/messages/' + segment(messageId);
  if (google) {
    if (!/^[a-f0-9]{1,64}$/i.test(messageId) || !z.email().safeParse(sender).success) return unavailable();
    const message = await http.json<{ id: string }>(gmail + path + '?format=minimal&fields=id');
    if (message.id !== messageId) changed();

    return 'https://mail.google.com/mail/u/?authuser=' + encodeURIComponent(sender) + '#all/' + messageId;
  }
  const message = await http.json<{ id: string; webLink?: string }>(graph + path + '?$select=id,webLink');
  if (message.id !== messageId) changed();

  return outlookLink(message.webLink);
}
