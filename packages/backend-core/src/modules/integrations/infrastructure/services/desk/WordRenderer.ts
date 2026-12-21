import { zipSync, strToU8 } from 'fflate';
import { parentPort, workerData } from 'node:worker_threads';

// Only reviewed plain text enters this writer. There is no template evaluation, URI
// resolution, binary document loading or archive extraction.
function text(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function paragraph(line: string, heading = false) {
  const style = heading ? '<w:rPr><w:b/><w:sz w:val="32"/></w:rPr>' : '';

  return '<w:p><w:r>' + style + '<w:t xml:space="preserve">' + text(line) + '</w:t></w:r></w:p>';
}

function row(line: string) {
  if (!line.startsWith('|') || !line.endsWith('|')) return undefined;
  const cells = line.slice(1, -1).split('|').map(cell => cell.trim());

  return cells.length >= 2 && cells.length <= 8 ? cells : undefined;
}

function table(rows: string[][]) {
  const width = Math.floor(9000 / rows[0].length);
  const columns = rows[0].map(() => '<w:gridCol w:w="' + width + '"/>').join('');
  const content = rows.map((cells, index) => {
    const cellsXml = cells.map(cell => '<w:tc><w:tcPr><w:tcW w:w="' + width + '" w:type="dxa"/></w:tcPr>'
      + paragraph(cell, index === 0) + '</w:tc>').join('');

    return '<w:tr>' + cellsXml + '</w:tr>';
  });

  return '<w:tbl><w:tblGrid>' + columns + '</w:tblGrid>' + content.join('') + '</w:tbl>' + paragraph('');
}

function reportBlocks(lines: string[]) {
  const blocks: string[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const header = row(line);
    const rule = header && row(lines[index + 1] ?? '');
    if (header && rule && header.length === rule.length && rule.every(cell => /^-{3,}$/.test(cell))) {
      const rows = [header];
      index++;
      while (index + 1 < lines.length && rows.length < 100) {
        const next = row(lines[index + 1]);
        if (next?.length !== header.length) break;
        rows.push(next);
        index++;
      }
      blocks.push(table(rows));
    } else if (/^#{1,3} /.test(line)) {
      blocks.push(paragraph(line.slice(line.indexOf(' ') + 1), true));
    } else {
      blocks.push(paragraph(line.replace(/^- /, '• ')));
    }
  }

  return blocks.join('');
}

export function renderWord(title: string, body: string, report = false) {
  const lines = body.split(/\r?\n/);
  const content = report ? reportBlocks(lines) : lines.map(line => paragraph(line)).join('');
  const document = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
    + '<w:body>' + paragraph(title, true) + content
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
  parentPort.postMessage(renderWord(workerData.title, workerData.body, workerData.report));
}
