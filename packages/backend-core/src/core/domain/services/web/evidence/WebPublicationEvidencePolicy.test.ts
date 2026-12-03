import assert from 'node:assert/strict';
import { validateWebPublicationEvidence, type WebPublicationEvidenceSpan } from './WebPublicationEvidencePolicy.js';

const url = 'https://www.npr.org/2026/10/23/g-s1-149503/hacking-php-flaws';
const article = (id: string, text: string): WebPublicationEvidenceSpan => ({ id, text, sourceRef: 'opened-article', url, observedKind: 'extracted_page' });
const witness = (evidenceSpanId = 'date', value = 'October 23, 2026') => ({ role: 'original_publication', evidenceSpanId, value });
const headline = article('e5', '# Hacking attempts rise after flaws found in program affecting 70 percent of websites\n\n');
const response = article('e20', 'As countries scrambled to prevent cyberattacks, numerous websites and pages were taken offline in the past few days. The U.S. National Security Agency warned organizations using PHP to "maintain heightened awareness" over the coming weeks. The U.K.\'s National Cyber Security Center called on organizations to "take immediate action" to update their websites to the latest fixed or patched version.\n\n');
const date = article('date', 'By Jane Author\n\nOctober 23, 2026, 12:22am EDT');

describe('WebPublicationEvidencePolicy', () => {
  it('rejects the actual BI headline and response witnesses despite a matching date in their URL', () => {
    for (const span of [headline, response]) {
      assert.equal(validateWebPublicationEvidence(witness(span.id), span.id, [span]), 'needsRevision');
      assert.equal(validateWebPublicationEvidence(witness(span.id, '2026/10/23'), span.id, [span]), 'needsRevision');
    }
  });

  it('allows an actual same-capture article date in a different shown header span', () => {
    assert.equal(validateWebPublicationEvidence(witness(), 'e5', [headline, date]), 'accepted');
    assert.equal(validateWebPublicationEvidence(witness(), null, [headline, date]), 'needsRevision');
  });

  it('keeps null classification and publication-role judgments explicitly fallible', () => {
    assert.equal(validateWebPublicationEvidence(null, 'e5', [headline]), 'accepted');

    const calendar = article('date', 'Site calendar: October 23, 2026');
    // The literal is shown. This helper cannot prove that the model assigned the correct semantic role.
    assert.equal(validateWebPublicationEvidence(witness(), 'e5', [headline, calendar]), 'accepted');
  });

  for (const value of ['2026年10月23日', '٢٣ أكتوبر ٢٠٢٦', '२३ अक्टूबर २०२६', '23. Oktober 2026', '23 octobre 2026']) {
    it(`binds an exact multilingual numeric literal ${value} without inferring its calendar normalization`, () => {
      assert.equal(validateWebPublicationEvidence(witness('date', value), 'e5', [headline, article('date', value)]), 'accepted');
    });
  }

  for (const text of [
    '[Article](https://example.org/2026/10/23/story)',
    '[Article][date]\n\n[date]: https://example.org/2026/10/23/story',
    '![Image](https://example.org/2026/10/23/image.jpg)',
    '![2026/10/23](https://example.org/image.jpg)',
    '`2026/10/23`',
    '```json\n{"date":"2026/10/23"}\n```',
    '<time datetime="2026/10/23"></time>',
    '<https://example.org/2026/10/23/story>',
    'https://example.org/2026/10/23/story',
    '[https://example.org/2026/10/23/story](https://example.org/2026/10/23/story)',
    'www.example.org/2026/10/23/story',
  ]) {
    it(`does not promote hidden or navigation-only date text from ${text.slice(0, 45)}`, () => {
      assert.equal(validateWebPublicationEvidence(witness('date', '2026/10/23'), 'e5', [headline, article('date', text)]), 'needsRevision');
    });
  }

  for (const label of [
    '**https://example.org/2026/10/23/story**',
    '*https://example.org/2026/10/23/story*',
    '***https://example.org/2026/10/23/story***',
    'https://example.org/**2026/10/23**/story',
    '**www.example.org/2026/10/23/story**',
  ]) {
    it(`does not promote a date from a formatted URL-only label: ${label}`, () => {
      for (const text of [`[${label}](https://example.org/article)`, `[${label}][article]\n\n[article]: https://example.org/article`]) {
        assert.equal(validateWebPublicationEvidence(witness('date', '2026/10/23'), 'e5', [headline, article('date', text)]), 'needsRevision');
      }
    });
  }

  it('preserves real formatted date labels and omitted-node boundaries within links', () => {
    for (const label of ['**October 23, 2026**', 'October *23*, **2026**']) {
      for (const text of [`[${label}](https://example.org/article)`, `[${label}][article]\n\n[article]: https://example.org/article`]) {
        assert.equal(validateWebPublicationEvidence(witness(), 'e5', [headline, article('date', text)]), 'accepted');
      }
    }

    for (const label of ['October `hidden`23, 2026', 'October ![hidden](https://example.org/image)23, 2026']) {
      for (const text of [`[${label}](https://example.org/article)`, `[${label}][article]\n\n[article]: https://example.org/article`]) {
        assert.equal(validateWebPublicationEvidence(witness(), 'e5', [headline, article('date', text)]), 'needsRevision');
      }
    }
  });

  it('keeps visible date labels, inline emphasis, tables and exact Unicode whitespace available', () => {
    for (const text of ['[October 23, 2026](https://example.org/archive)', '**October** 23, 2026', '| Date |\n|---|\n| October 23, 2026 |']) {
      assert.equal(validateWebPublicationEvidence(witness(), 'e5', [headline, article('date', text)]), 'accepted');
    }

    assert.equal(validateWebPublicationEvidence(witness('date', '23\u00a0October 2026'), 'e5', [headline, article('date', '23\u00a0October 2026')]), 'accepted');
    assert.equal(validateWebPublicationEvidence(witness('date', '23 October 2026'), 'e5', [headline, article('date', '23\u00a0October 2026')]), 'needsRevision');
  });

  it('does not splice a literal across excluded code or image contents', () => {
    for (const text of ['October `hidden`23, 2026', 'October ![hidden](https://example.org/image)23, 2026']) {
      assert.equal(validateWebPublicationEvidence(witness(), 'e5', [headline, article('date', text)]), 'needsRevision');
    }
  });

  it('requires actual shown extracted-page identity rather than search or legacy metadata', () => {
    for (const replacement of [
      { ...date, observedKind: 'search_result' as const },
      { ...date, observedKind: undefined },
      { ...date, sourceRef: undefined },
      { ...date, url: undefined },
      { ...date, text: '' },
    ]) assert.equal(validateWebPublicationEvidence(witness(), 'e5', [headline, replacement]), 'needsRevision');

    assert.equal(validateWebPublicationEvidence(witness(), 'e5', [{ ...headline, observedKind: 'search_result' }, date]), 'needsRevision');
  });

  it('rejects other captures even if their URLs match, and other URLs even if their sourceRefs match', () => {
    for (const replacement of [{ ...date, sourceRef: 'refreshed-capture' }, { ...date, url: 'https://example.org/other' }]) {
      assert.throws(() => validateWebPublicationEvidence(witness(), 'e5', [headline, replacement]), { code: 'web_citation_unverified' });
    }
  });

  it('rejects every malformed field before returning a missing-witness revision', () => {
    for (const value of [undefined, [], 'date', true, 1,
      { ...witness(), role: 'event' }, { ...witness(), role: ['original_publication'] },
      { ...witness(), extra: true }, { evidenceSpanId: 'date', value: '2026' },
      { ...witness(), evidenceSpanId: ['date'] }, { ...witness(), evidenceSpanId: '' },
      { ...witness(), value: 2026 }, { ...witness(), value: null }, { ...witness(), value: '' },
      { ...witness(), value: '   ' }, { ...witness(), value: 'October' }, { ...witness(), value: '1'.repeat(121) },
      { ...witness(), value: '2026\0' },
    ]) assert.throws(() => validateWebPublicationEvidence(value, null, [headline, date]), { code: 'web_citation_unverified' });
  });

  it('rejects unknown or duplicate handles before returning an absent-value revision', () => {
    for (const [proof, selected, inventory] of [
      [witness('unknown'), null, [headline, date]],
      [witness(), 'unknown', [headline, date]],
      [witness(), 'e5', [headline, date, date]],
      [witness(), 'e5', Array.from({ length: 201 }, () => date)],
    ] as const) assert.throws(() => validateWebPublicationEvidence(proof, selected, inventory), { code: 'web_citation_unverified' });
  });

  it('preserves both caller objects and meaningful source spelling', () => {
    const proof = Object.freeze(witness());
    const spans = Object.freeze([Object.freeze(headline), Object.freeze(date)]);
    const before = JSON.stringify({ proof, spans });

    assert.equal(validateWebPublicationEvidence(proof, 'e5', spans), 'accepted');
    assert.equal(JSON.stringify({ proof, spans }), before);
  });
});
