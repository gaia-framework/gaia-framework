import { useEffect, useRef, useState, type RefObject } from 'react';
import { FiArrowDown, FiArrowUp, FiChevronsDown, FiChevronsUp } from 'react-icons/fi';
import type { useTurnPages } from './useTurnPages';

type Props = {
  viewport: RefObject<HTMLDivElement | null>;
  pages: ReturnType<typeof useTurnPages>;
};

export function HistoryNavigation({ viewport, pages }: Props) {
  const { total, loading, failed, move, page } = pages;
  const [position, setPosition] = useState(total);
  const [editing, setEditing] = useState(false);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const view = viewport.current;
    if (!view) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) visible.add(entry.target);
          else visible.delete(entry.target);
        }
        if (visible.size) {
          setPosition(Math.min(...Array.from(visible, (row) => Number(row.getAttribute('data-turn')) + 1)));
        }
      },
      { root: view },
    );
    const visible = new Set<Element>();
    for (const row of view.querySelectorAll('[data-turn]')) observer.observe(row);
    return () => observer.disconnect();
  }, [page.historyStart, page.history.length, viewport]);

  function close() {
    setEditing(false);
    requestAnimationFrame(() => button.current?.focus());
  }

  return (
    <nav className="history-nav" aria-label="Conversation history" aria-busy={loading}>
      <button title="First turn" aria-label="First turn" onClick={() => void move(0)}>
        <FiChevronsUp />
      </button>
      {editing ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const input = event.currentTarget.elements.namedItem('turn') as HTMLInputElement;
            void move(input.valueAsNumber - 1);
            close();
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') close();
          }}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setEditing(false);
          }}
        >
          <input
            name="turn"
            aria-label="Turn number"
            type="number"
            inputMode="numeric"
            min="1"
            max={total}
            required
            defaultValue={position}
            autoFocus
            onFocus={(e) => e.target.select()}
          />
          <button>Go</button>
        </form>
      ) : failed !== undefined ? (
        <button onClick={() => void move(failed)}>Couldn’t load · Retry</button>
      ) : (
        <button ref={button} title="Jump to turn" onClick={() => setEditing(true)}>
          Turn {position.toLocaleString()} of {total.toLocaleString()}
          {loading && (position <= page.historyStart + 10 ? <FiArrowUp /> : <FiArrowDown />)}
        </button>
      )}
      <button title="Latest turn" aria-label="Latest turn" onClick={() => void move(total - 1)}>
        <FiChevronsDown />
      </button>
    </nav>
  );
}
