import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { TurnPopover } from '../models/ModelPicker';
import type { Setup } from './WorkspaceSettings';

type Branches = { branches: string[]; truncated: boolean };

export function useBranches(setup: Setup | undefined, editing: boolean) {
  const [result, setResult] = useState<Branches>();
  const [failed, setFailed] = useState(false);
  const [attempt, refresh] = useState(0);
  const target = setup?.target.id;
  const api = setup?.api;
  useEffect(() => {
    let active = true;
    setResult(undefined);
    setFailed(false);
    if (editing && api?.startingBranches && target) {
      api.startingBranches(target).then(data => {
        if (!Array.isArray(data.branches) || !data.branches.includes(data.defaultBranch)) throw new Error('No branches');
        if (active) setResult(data);
      }).catch(() => { if (active) setFailed(true); });
    }
    return () => { active = false; };
  }, [editing, api, target, attempt]);
  const fallback = setup?.target.baseBranches ?? (setup ? [setup.target.branch] : []);
  return {
    names: result?.branches ?? fallback, truncated: result?.truncated, failed,
    pending: !!(editing && api?.startingBranches && !result && !failed),
    retry: () => refresh(n => n + 1),
  };
}

type PickerProps = Readonly<{
  choices: ReturnType<typeof useBranches>;
  current: string;
  select: (branch: string) => void;
}>;

function BranchList({ choices, current, select }: PickerProps) {
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(current);
  const id = useId();
  const search = useRef<HTMLInputElement>(null);
  const prefix = query.trim().toLowerCase();
  const matches = choices.names.filter(name => name.toLowerCase().includes(prefix));
  const preferred = matches.findIndex(name => name.toLowerCase() === prefix);
  const active = matches.includes(cursor) ? matches.indexOf(cursor) : Math.max(0, preferred);
  const highlighted = matches[active];

  useLayoutEffect(() => { search.current?.focus({ preventScroll: true }); }, []);
  useLayoutEffect(() => {
    const row = document.getElementById(id + '-' + active);
    row?.scrollIntoView?.({ block: 'nearest' });
  }, [active, highlighted, id]);

  function move(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      if (highlighted) select(highlighted);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      select(current);
      return;
    }
    const delta = { ArrowDown: 1, ArrowUp: -1, PageDown: 6, PageUp: -6 }[event.key];
    if (delta && matches.length) {
      event.preventDefault();
      setCursor(matches[Math.max(0, Math.min(active + delta, matches.length - 1))]);
    }
  }

  return <>
    <input role="combobox" aria-expanded="true" aria-autocomplete="list" aria-controls={id}
      aria-activedescendant={highlighted ? id + '-' + active : undefined}
      aria-label="Search branches" placeholder="Search branches" autoComplete="off" autoCapitalize="none"
      spellCheck={false} value={query} ref={search} onKeyDown={move}
      onChange={event => { setQuery(event.target.value); setCursor(event.target.value ? '' : current); }} />
    {choices.names.length > 6 && !choices.pending && matches.length > 0 && <small role="status">
      {prefix ? matches.length + ' of ' : ''}{choices.names.length} branches{choices.truncated && ' · List limited by host'}
    </small>}
    <div id={id} className="gaia-branch-list" role="listbox" aria-label="Starting branches">
      {matches.map((name, index) => (
        <button type="button" role="option" id={id + '-' + index} key={name} tabIndex={-1}
          aria-selected={current === name} data-highlighted={index === active}
          onClick={() => select(name)}>
          <span>{name}</span>{current === name && <span aria-hidden="true">✓</span>}
        </button>
      ))}
    </div>
    {choices.pending && <small role="status">Loading branches…</small>}
    {!matches.length && !choices.pending && <small role="status">No matching branches{choices.truncated && ' in this list'}</small>}
    {!choices.failed && !choices.pending && choices.names.length === 1 && <small>Only this branch is available on the host.</small>}
  </>;
}

export function StartingBranch({ choices, current, select }: PickerProps) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  function choose(name: string) {
    if (name !== current) select(name);
    anchor.current?.querySelector<HTMLElement>('[popover]')?.hidePopover();
    anchor.current?.querySelector('button')?.focus({ preventScroll: true });
  }
  return <div className="gaia-branch-chooser" ref={anchor}>
    <TurnPopover dropdown label={'Starting branch, ' + current} disabled={false} onOpenChange={setOpen}
      trigger={<><span>Starting branch</span><b>{current}</b>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor"
          strokeWidth="1.5" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg></>}>
      {open && <BranchList choices={choices} current={current} select={choose} />}
    </TurnPopover>
    {choices.failed && <small role="status">Using configured branches. <button type="button" onClick={choices.retry}>Retry</button></small>}
  </div>;
}
