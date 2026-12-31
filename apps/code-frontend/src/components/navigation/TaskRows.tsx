import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { CodeSummary } from '@gaia-framework/code-preview-client';

const batch = 40;

// Search and grouping always use the full index. Only build rows as the user
// approaches them. A real button also works with a keyboard or no observer.
export function TaskRows({
  rows,
  entry,
  initiallyVisible = true,
}: Readonly<{
  rows: CodeSummary[];
  entry: (row: CodeSummary) => ReactNode;
  initiallyVisible?: boolean;
}>) {
  const [count, setCount] = useState(initiallyVisible ? batch : 0);
  const next = useRef<HTMLButtonElement>(null);
  const hasMore = count < rows.length;

  useEffect(() => {
    const button = next.current;
    if (!button || !window.IntersectionObserver) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setCount(count + batch);
      },
      // In landscape the whole sidebar scrolls. Observing the expanding
      // sessions list itself would load every batch without a single scroll.
      { root: button.closest('aside'), rootMargin: '240px 0px' },
    );
    observer.observe(button);
    return () => observer.disconnect();
  }, [count, hasMore]);

  return (
    <>
      {rows.slice(0, count).map(entry)}
      {hasMore && (
        <button className="more-tasks" ref={next} onClick={() => setCount(count + batch)}>
          {count ? 'Show more tasks' : 'Show tasks'}
        </button>
      )}
    </>
  );
}
