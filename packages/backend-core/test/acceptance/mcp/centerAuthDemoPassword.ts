import assert from 'node:assert/strict';

// The pinned CenterAuth fixture advertises its disposable logins on its consent page.
export function centerAuthDemoPassword(html: string, name: 'alice' | 'bob'): string {
  const hints = html.matchAll(/<code>(alice|bob)@example\.com \/ ([^\s<]+)<\/code>/g);
  const hint = Array.from(hints).find(match => match[1] === name);
  assert(hint, 'CenterAuth consent page must advertise the selected demo account');
  return hint[2];
}
