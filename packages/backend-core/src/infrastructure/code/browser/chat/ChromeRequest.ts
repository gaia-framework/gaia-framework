// Resolve the leading request before running a model. Never ask a model to
// infer consent from the rest of a prompt, a transcript, or a tool result.
const prefix = /^@chrome(?:\s|$)/i;
const sites = new Map([
  ['youtube', 'youtube.com'],
  ['google ai studio', 'aistudio.google.com'],
  ['github', 'github.com'],
  ['gmail', 'mail.google.com'],
  ['google docs', 'docs.google.com'],
  ['google drive', 'drive.google.com'],
  ['google calendar', 'calendar.google.com'],
]);

const request = /^(?:please[ ,]+)?(?:(?:can|could|would) you (?:please )?)?/i;
const action = /^(?:use|access|check|inspect|read|summarize|look at|open|switch to|(?:tell me |see )?what(?:['’]s| is) (?:on|in)) (?:my|the) /i;
const end = /^(?:$|[.,?!;:](?:\s|$)| (?:and|to|then|in chrome)\b)/i;
const selection = /^(?:,? (?:and |then )?|[.!] )(?:select|open|inspect|check|switch to|read|summarize|use) /i;

function directory(text: string) {
  const list = /^(?:list|show(?: me)?|tell me|what are|which are) (?:all )?(?:of )?my (?:open )?(?:chrome tabs|tabs (?:open )?in chrome)\b/i.exec(text)
    ?? /^(?:(?:show|tell) me )?(?:what|which) tabs (?:do i|i) have open in chrome\b/i.exec(text)
    ?? /^(?:list|show(?: me)?) (?:all )?(?:the )?tabs i have open in chrome\b/i.exec(text);
  if (list && end.test(text.slice(list[0].length))) {
    return { list: true as const, directoryOnly: !selection.test(text.slice(list[0].length)) };
  }
  const search = /^(?:search|look through) my (?:open )?(?:chrome tabs|tabs in chrome) for ([^\r\n]+)/i.exec(text);
  if (search) {
    const next = search[1].search(/(?:,? (?:and |then )|[.!] )/i);
    return { list: true as const, directoryOnly: next < 0 || !selection.test(search[1].slice(next)) };
  }
}

export function naturalChromeRequest(prompt: string) {
  // Keep the grammar deliberately small. A literal title must be quoted and
  // only known services and complete hostnames can imply a site.
  const text = prompt.slice(0, 512).replace(/[ \t]+/g, ' ').replace(request, '');
  const tabs = directory(text);
  if (tabs) return tabs;

  const verb = action.exec(text);
  if (!verb) return;
  const target = text.slice(verb[0].length);
  const active = /^(?:active|current) (?:chrome tab|tab in chrome)\b/i.exec(target);
  if (active && end.test(target.slice(active[0].length))) return { site: 'active' };

  const opening = /^(?:(?:currently )?open(?:ed)? )?/;
  const selector = /(?:"([^"\r\n]{1,120})"|“([^”\r\n]{1,120})”|([a-z0-9.-]{1,120}|google (?:ai studio|docs|drive|calendar)))/;
  const match = new RegExp(opening.source + selector.source + / (?:chrome )?tab\b/.source, 'i').exec(target);
  if (!match || !end.test(target.slice(match[0].length))) return;
  const title = (match[1] ?? match[2])?.trim();
  if (title) return { title };
  const name = match[3]?.toLowerCase();
  if (!name) return;
  const site = sites.get(name) ?? name;
  if (/^(?:[a-z0-9-]+\.)+[a-z]{2,63}$/.test(site)) return { site };
}

// Even a malformed explicit command must pass the same session freshness
// checks and must never be turned into a queued or steered connection.
export function isChromeRequest(prompt: string) {
  return prefix.test(prompt) || !!naturalChromeRequest(prompt);
}
