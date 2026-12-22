import type { DeskInput } from '../../../domain/models/Desk.js';
import { changed, DeskHttp, docs, fingerprint, segment, unsupported } from './DeskHttp.js';

interface TextElement {
  startIndex?: number;
  endIndex: number;
  textRun?: { content: string; textStyle?: { link?: unknown } };
}

interface Block {
  endIndex: number;
  sectionBreak?: unknown;
  paragraph?: {
    bullet?: unknown;
    positionedObjectIds?: string[];
    elements: TextElement[];
  };
}

interface Tab {
  tabId?: string;
  tabProperties?: { tabId: string; parentTabId?: string };
  childTabs?: Tab[];
  documentTab: {
    body: { content: Block[] };
    headers?: object;
    footers?: object;
    footnotes?: object;
    inlineObjects?: object;
    positionedObjects?: object;
    namedRanges?: object;
  };
}

interface Document {
  documentId: string;
  revisionId: string;
  tabs: Tab[];
}

function complex(): never {
  unsupported('Use Google Docs for multi-tab documents, suggestions, links, lists or embedded content.');
}

function reviewedTabId({ tabProperties, tabId }: Tab) {
  // Older Docs responses put the ID directly on the tab. Never guess a write target.
  const id = tabProperties === undefined ? tabId : tabProperties?.tabId;
  if (typeof id !== 'string' || !id.trim() || tabProperties?.parentTabId) complex();
  if (tabId !== undefined && tabId !== id) complex();

  return id;
}

function singleTab(document: Document) {
  const tab = document.tabs?.[0];
  if (!tab || document.tabs.length !== 1 || tab.childTabs?.length || !tab.documentTab?.body?.content?.length)
    complex();
  const { headers, footers, footnotes, inlineObjects, positionedObjects, namedRanges } = tab.documentTab;
  if ([headers, footers, footnotes, inlineObjects, positionedObjects, namedRanges]
    .some(value => value && Object.keys(value).length)) complex();

  return { tab, tabId: reviewedTabId(tab) };
}

function hasSuggestions(data: object) {
  return Object.keys(data).some(key => key.startsWith('suggested'));
}

function plainText(element: TextElement, index: number) {
  const run = element.textRun;
  if (!run || typeof run.content !== 'string' || run.textStyle?.link || hasSuggestions(run)) complex();
  if (element.startIndex !== index || element.endIndex !== index + run.content.length) complex();

  return run.content;
}

function bodyText(tab: Tab) {
  const blocks = tab.documentTab.body.content;
  let text = '';
  for (const block of blocks) {
    if (block === blocks[0] && block.sectionBreak && block.endIndex === 1) continue;
    const paragraph = block.paragraph;
    if (!paragraph || paragraph.bullet || paragraph.positionedObjectIds?.length || hasSuggestions(paragraph)) complex();
    for (const element of paragraph.elements) text += plainText(element, text.length + 1);
    if (block.endIndex !== text.length + 1 || !text.endsWith('\n')) complex();
  }
  if (text.length > 32001) unsupported('Select a shorter document.');
  if (!text.endsWith('\n')) complex();

  // The final paragraph delimiter is structural. Docs rejects ranges that delete it.
  return text.slice(0, -1);
}

export async function readDoc(http: DeskHttp, id: string) {
  const url = docs + '/' + segment(id) + '?includeTabsContent=true&suggestionsViewMode=SUGGESTIONS_INLINE';
  const document = await http.json<Document>(url);
  if (document.documentId !== id || !document.revisionId) changed();
  const { tab, tabId } = singleTab(document);

  return { text: bodyText(tab), revision: document.revisionId, tabId };
}

type Snapshot = Awaited<ReturnType<typeof readDoc>>;

// Compare Unicode scalars but send zero-based UTF-16 offsets, plus Docs' initial section break.
function delta(original: string, proposed: string) {
  const before = [...original];
  const after = [...proposed];
  let first = 0;
  const end = Math.min(before.length, after.length);
  while (first < end && before[first] === after[first]) first++;
  let keep = 0;
  while (keep < end - first && before.at(-keep - 1) === after.at(-keep - 1)) keep++;
  const removed = before.slice(first, before.length - keep).join('');
  const inserted = after.slice(first, after.length - keep).join('');
  const startIndex = before.slice(0, first).join('').length + 1;

  return { removed, inserted, startIndex, endIndex: startIndex + removed.length };
}

export function docReview(doc: Snapshot, proposal?: string) {
  if (!proposal?.trim() || /[\r\uE000-\uF8FF\p{Cs}]/u.test(proposal))
    unsupported('Use plain text and standard line breaks for Google Docs.');
  const patch = delta(doc.text, proposal);
  if (!patch.removed && !patch.inserted) unsupported('The document already contains this text.');
  const lines = [
    'Single Google Doc tab. Only the changed range is replaced. Its formatting may change.',
    'Original text\n' + doc.text,
    '− Removed\n' + (patch.removed || '(nothing)'),
    '+ Inserted\n' + (patch.inserted || '(nothing)'),
    'Reviewed revision · ' + fingerprint([doc.revision, doc.tabId, doc.text, proposal]),
  ];

  return { patch, lines };
}

export async function replaceDoc(http: DeskHttp, input: DeskInput, approved: string[], authorize: () => Promise<void>) {
  const doc = await readDoc(http, input.resourceId!);
  const { patch, lines } = docReview(doc, input.body);
  if (approved.at(-1) !== lines.at(-1)) changed();
  const { startIndex, endIndex, inserted } = patch;
  const requests = [];
  if (endIndex > startIndex)
    requests.push({ deleteContentRange: { range: { tabId: doc.tabId, startIndex, endIndex } } });
  if (inserted)
    requests.push({ insertText: { location: { tabId: doc.tabId, index: startIndex }, text: inserted } });

  await authorize();
  const result = await http.json<{ documentId?: string; replies?: object[] }>(
    docs + '/' + segment(input.resourceId) + ':batchUpdate', 'POST',
    { requests, writeControl: { requiredRevisionId: doc.revision } },
  );
  if (result.documentId !== input.resourceId || result.replies?.length !== requests.length) changed();

  return 'Document updated';
}
