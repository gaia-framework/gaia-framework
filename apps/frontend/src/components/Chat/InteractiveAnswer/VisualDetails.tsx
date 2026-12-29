import { useId, useRef, useState } from 'react';
import { FiArrowDown, FiArrowRight, FiArrowUp, FiChevronDown, FiChevronLeft, FiChevronRight, FiSearch } from 'react-icons/fi';
import type { VisualItem, VisualProps } from './VisualBlock';

const pageSize = 6;
type Sort = { field: number; descending: boolean };
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

function compare(a: string, b: string) {
  if (a && b && Number.isFinite(Number(a)) && Number.isFinite(Number(b))) return Number(a) - Number(b);
  return collator.compare(a, b);
}

function tableCells(items: VisualItem[], value: string) {
  const custom = value.split('|').map(s => s.trim());
  const width = Math.min(8, custom.length);
  const simple = items.map(item => [item.label, item.value, item.detail]);
  const extended = simple.map(([key, main, notes]) => [key, main, ...notes.split('|').map(s => s.trim())]);
  if (custom.length === width && width > 3 && extended.every(row => row.length === width)) {
    return { headings: custom, cells: extended };
  }
  const count = custom[2] || items.some(item => item.detail) ? 3 : 2;
  const headings = ['Item', 'Value', 'Details'].slice(0, count).map((heading, i) => custom[i] || heading);
  if (custom.length > 3) headings[2] = custom.slice(2).join(' · ');
  return { headings, cells: simple.map(row => row.slice(0, count)) };
}

export function VisualTable({ label, value, items, search }: Readonly<VisualProps>) {
  const [filter, setFilter] = useState('');
  const [sort, setSort] = useState<Sort>();
  const [requestedPage, setRequestedPage] = useState(0);
  // Some models put the delimited column names in the title instead of the value.
  const headingsInLabel = !value.trim() && label.includes('|') && label.split('|').every(part => part.trim());
  const title = headingsInLabel ? '' : label;
  const { headings, cells } = tableCells(items, headingsInLabel ? label : value);
  const tableName = title || headings.join(', ');
  const query = (search ?? filter).trim().toLocaleLowerCase();
  const rows = cells.filter(row => row.some(cell => cell.toLocaleLowerCase().includes(query)));
  if (sort) {
    const { field, descending } = sort;
    rows.sort((a, b) => compare(a[field] ?? '', b[field] ?? '') * (descending ? -1 : 1));
  }
  const lastPage = Math.max(0, Math.ceil(rows.length / pageSize) - 1);
  const page = Math.min(lastPage, requestedPage);
  const start = page * pageSize;

  function changeOrder(field: number) {
    if (sort?.field !== field) setSort({ field, descending: false });
    else setSort(sort.descending ? undefined : { field, descending: true });
    setRequestedPage(0);
  }

  return (
    <section className="answer-visual" aria-label={tableName}>
      <div className="visual-heading">
        {title && <h4>{title}</h4>}
        {search === undefined && (items.length >= 4 || filter) && (
          <label className="visual-search">
            <FiSearch aria-hidden="true" />
            <input type="search" aria-label={'Filter ' + (title || 'rows')} placeholder="Filter rows" value={filter}
              onChange={event => { setFilter(event.target.value); setRequestedPage(0); }} />
          </label>
        )}
      </div>
      <div className="visual-scroll" tabIndex={headings.length > 3 ? 0 : undefined}>
        <table className="visual-table" aria-label={tableName} style={{ minWidth: headings.length > 3 ? headings.length * 7 + 'rem' : undefined }}>
          <thead>
            <tr>
              {headings.map((heading, field) => {
                const ordered = sort?.field === field;
                return (
                  <th scope="col" key={field} aria-sort={ordered ? (sort.descending ? 'descending' : 'ascending') : 'none'}>
                    <button type="button" onClick={() => changeOrder(field)}>
                      {heading}
                      {ordered ? (sort.descending ? <FiArrowDown /> : <FiArrowUp />) : <FiChevronDown />}
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.slice(start, start + pageSize).map((item, i) => (
              <tr key={i}>
                <th scope="row">{item[0]}</th>
                {item.slice(1).map((cell, column) => <td key={column}>{cell}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!rows.length && <p className="visual-empty" role="status">No matching rows</p>}
      {rows.length > 0 && (items.length > pageSize || query) && (
        <div className="visual-pagination">
          <output>{start + 1}–{Math.min(start + pageSize, rows.length)} of {rows.length}</output>
          <button type="button" aria-label="Previous page" disabled={page === 0} onClick={() => setRequestedPage(page - 1)}>
            <FiChevronLeft />
          </button>
          <button type="button" aria-label="Next page" disabled={page === lastPage} onClick={() => setRequestedPage(page + 1)}>
            <FiChevronRight />
          </button>
        </div>
      )}
    </section>
  );
}

type StepsProps = Pick<VisualProps, 'label' | 'items'> & { kind: 'diagram' | 'timeline' };

function targetIndex(items: VisualItem[], index: number) {
  const target = items[index].value.trim();
  if (target) return items.findIndex(item => item.label === target);
  return index + 1 < items.length ? index + 1 : -1;
}

export function VisualSteps({ label, items, kind }: StepsProps) {
  const id = useId();
  const [open, setOpen] = useState(0);
  const steps = useRef<Array<HTMLElement | null>>([]);
  const diagram = kind === 'diagram';

  function jump(target: number) {
    setOpen(target);
    steps.current[target]?.focus();
  }

  return (
    <section className="answer-visual" aria-label={label}>
      {label && <h4>{label}</h4>}
      <ol className={'visual-steps visual-' + kind}>
        {items.map(({ label: title, value, detail }, i) => {
          const next = diagram ? targetIndex(items, i) : -1;
          const expandable = Boolean(detail || (diagram && (next !== -1 || value)));
          const expanded = expandable && open === i;
          const panelId = id + '-' + i;
          const content = (
            <>
              <span className="visual-node" aria-hidden="true">{i + 1}</span>
              <span>{!diagram && value && <small>{value}</small>}{title.replace(/^\d+[.)]\s+/, '')}</span>
            </>
          );
          return (
            <li key={i} data-highlighted={expanded} data-linked={!diagram || next === i + 1}>
              {expandable ? (
                <button type="button" aria-expanded={expanded} aria-controls={panelId}
                  ref={node => { steps.current[i] = node; }} onClick={() => setOpen(expanded ? -1 : i)}>
                  {content}
                  <FiChevronDown aria-hidden="true" />
                </button>
              ) : (
                <span className="visual-static" tabIndex={-1} ref={node => { steps.current[i] = node; }}>
                  {content}
                </span>
              )}
              <div id={panelId} hidden={!expanded}>
                {detail && <p>{detail}</p>}
                {next !== -1 && (
                  <button type="button" className="visual-link" onClick={() => jump(next)}>
                    <FiArrowRight aria-hidden="true" />{items[next].label}
                  </button>
                )}
                {diagram && next === -1 && value && <small>{value}</small>}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
