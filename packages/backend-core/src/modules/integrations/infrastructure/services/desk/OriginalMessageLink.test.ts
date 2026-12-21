import { rejects } from 'node:assert/strict';
import { expect } from 'chai';
import type { DeskHttp } from './DeskHttp.js';
import { originalMessageLink } from './OriginalMessageLink.js';

describe('Original email links', () => {
  const resolve = (webLink?: string, google = false, id = 'ab12') =>
    originalMessageLink({ json: async () => ({ id, webLink }) } as unknown as DeskHttp,
      google, 'owner+work@example.com', 'ab12');

  it('opens the verified Gmail message in the selected mailbox', async () => {
    expect(await resolve(undefined, true)).to.equal('https://mail.google.com/mail/u/?authuser=owner%2Bwork%40example.com#all/ab12');
    await rejects(resolve(undefined, true, 'other'));
  });

  it('limits Outlook web links to known message views and discards unrelated parameters', async () => {
    const link = 'https://outlook.office.com/owa/?ItemID=A%3D&viewmodel=ReadMessageItem';
    expect(await resolve(link + '&ignored=y')).to.equal(link);
    for (const unsupported of [undefined, 'not a link', 'http://outlook.office.com/owa/', link.replace('.com', '.com.invalid'),
      link.replace('.com', '.com:444'), link.replace('/owa/', '/other/'), link.replace('https://', 'https://user@')])
      await rejects(resolve(unsupported));
    await rejects(resolve(link, false, 'old'));
  });
});
