import { zipSync, strToU8 } from 'fflate';
import { parentPort, workerData } from 'node:worker_threads';

// Only literal paragraphs enter this writer. There is no template evaluation, URI
// resolution, binary document loading or archive extraction.
function text(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function paragraph(line: string, heading = false) {
  const style = heading ? '<w:rPr><w:b/><w:sz w:val="32"/></w:rPr>' : '';

  return '<w:p><w:r>' + style + '<w:t xml:space="preserve">' + text(line) + '</w:t></w:r></w:p>';
}

function render(title: string, body: string) {
  const document = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
    + '<w:body>' + paragraph(title, true) + body.split(/\r?\n/).map(line => paragraph(line)).join('')
    + '</w:body></w:document>';

  return zipSync({
    '[Content_Types].xml': strToU8(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
      + '</Types>',
    ),
    '_rels/.rels': strToU8(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + '<Relationship Id="doc" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
      + '</Relationships>',
    ),
    'word/document.xml': strToU8(document),
  }, { level: 0, mtime: new Date(2000, 0, 1) });
}

if (parentPort && workerData?.kind === 'word') {
  parentPort.postMessage(render(workerData.title, workerData.body));
}
