import { expect } from 'chai';
import { strFromU8, unzipSync } from 'fflate';
import { PrivateDocumentRenderer } from './PrivateDocumentRenderer.js';
import { renderWord } from './WordRenderer.js';

describe('Private Word report format', () => {
  it('renders approved Word bytes through the isolated worker', async () => {
    const title = 'Test';
    const body = '# Report\n- One\n- Two';
    const document = await new PrivateDocumentRenderer().render({
      provider: 'local', kind: 'document', title, body, format: 'docx',
    }, true);
    expect(document.name).to.equal('Test.docx');
    expect(document.bytes).to.deep.equal(Buffer.from(renderWord(title, body, true)));
  });

  it('preserves previous literal exports and interprets only fixed report blocks', () => {
    const input = '# Heading\n- Agenda\n| A | B |\n| --- | --- |\n| <w:instrText> | & |\n| unmatched |';
    const original = unzipSync(renderWord('Test', input));
    const reviewed = renderWord('Test', input, true);
    const formatted = unzipSync(reviewed);
    expect(Object.keys(formatted)).to.have.members(['[Content_Types].xml', '_rels/.rels', 'word/document.xml']);
    expect(strFromU8(original['word/document.xml'])).to.include('# Heading').and.not.include('<w:tbl>');
    const xml = strFromU8(formatted['word/document.xml']);
    expect(xml).to.include('• Agenda').and.include('<w:tbl>').and.include('| unmatched |');
    expect(xml).to.include('&lt;w:instrText&gt;').and.not.include('<w:instrText>');
    expect(renderWord('Test', input, true)).to.deep.equal(reviewed);
    expect(renderWord('Test', input + ' changed', true)).not.to.deep.equal(reviewed);
  });
});
