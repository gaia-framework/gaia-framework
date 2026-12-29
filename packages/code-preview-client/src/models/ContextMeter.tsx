import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { ContextUsage } from '../CodeClient';
import './context-meter.css';

function percentLabel(inputTokens: number, usableTokens: number) {
  const percent = Math.round((100 * inputTokens) / usableTokens);
  if (inputTokens > 0 && percent === 0) return '<1';
  return percent === 100 && inputTokens < usableTokens ? '>99' : String(percent);
}

export function contextLabel(usage?: ContextUsage) {
  if (!usage) return;
  const { inputTokens, windowTokens, reservedOutputTokens, usableTokens, accuracy } = usage;
  if (
    ![inputTokens, windowTokens, reservedOutputTokens, usableTokens].every(Number.isSafeInteger) ||
    inputTokens < 0 ||
    reservedOutputTokens < 0 ||
    usableTokens < 1 ||
    windowTokens - reservedOutputTokens !== usableTokens ||
    inputTokens > usableTokens ||
    (accuracy !== 'estimated' && accuracy !== 'measured') ||
    !Number.isFinite(Date.parse(usage.at))
  )
    return;
  const shown = percentLabel(inputTokens, usableTokens);
  return {
    text: (accuracy === 'estimated' ? 'About ' : '') + shown + '% used',
    tokens: inputTokens.toLocaleString() + ' / ' + usableTokens.toLocaleString() + ' input tokens',
  };
}

export function ContextMeter({ usage, agentName }: { usage?: ContextUsage; agentName?: string }) {
  const label = contextLabel(usage);
  const heading = agentName ? 'Context window · ' + agentName : 'Context window';
  return usage && label ? <ContextDetails usage={usage} label={label} heading={heading} /> : null;
}

function ContextDetails({
  usage,
  label,
  heading,
}: Readonly<{
  usage: ContextUsage;
  heading: string;
  label: NonNullable<ReturnType<typeof contextLabel>>;
}>) {
  const panel = useRef<HTMLDialogElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const title = useId();
  const panelId = useId();
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    if (!open) return;
    function place() {
      if (!button.current || !panel.current) return;
      const rect = button.current.getBoundingClientRect();
      const box = panel.current;
      const left = Math.max(
        10,
        Math.min(rect.right - box.offsetWidth + 12, innerWidth - box.offsetWidth - 10),
      );
      // Anchor above the whole control row when model and effort wrap on small screens.
      const row = button.current.closest('.composer-actions')?.getBoundingClientRect() ?? rect;
      const top = row.top - box.offsetHeight - 8;
      box.style.left = left + 'px';
      box.style.top =
        Math.max(10, top < 10 && row.bottom + box.offsetHeight + 8 < innerHeight ? row.bottom + 8 : top) +
        'px';
    }
    const observer = new ResizeObserver(place);
    if (panel.current) observer.observe(panel.current);
    const row = button.current?.closest('.composer-actions');
    if (row) observer.observe(row);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    place();
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open]);

  const caption = heading + ' · ' + label.text + ' · ' + label.tokens;
  return (
    <span className="trace-budget">
      <button
        type="button"
        aria-label={caption}
        title={heading}
        aria-haspopup="dialog"
        aria-expanded={open}
        ref={button}
        popoverTarget={panelId}
      >
        <svg width="19" height="19" viewBox="0 0 20 20" fill="none" strokeWidth="2.4" aria-hidden="true">
          <circle cx="10" cy="10" r="7.5" stroke="currentColor" opacity=".74" />
          <circle
            cx="10"
            cy="10"
            r="7.5"
            stroke="var(--accent, var(--bs-primary, currentColor))"
            pathLength="100"
            strokeDasharray={(100 * usage.inputTokens) / usage.usableTokens + ' 100'}
            strokeLinecap={usage.inputTokens ? 'round' : 'butt'}
            transform="rotate(-90 10 10)"
          />
        </svg>
      </button>
      <dialog
        id={panelId}
        popover="auto"
        ref={panel}
        aria-labelledby={title}
        onToggle={(event) => setOpen(event.newState === 'open')}
      >
        <strong id={title}>{heading}</strong>
        <button
          type="button"
          aria-label="Close context window"
          popoverTarget={panelId}
          popoverTargetAction="hide"
        >
          ×
        </button>
        <div className="context-amount">
          <strong>{label.text}</strong>
          <span>{label.tokens}</span>
        </div>
        <progress value={usage.inputTokens} max={usage.usableTokens} aria-label="Input tokens used" />
        <dl>
          <dt>Total context</dt>
          <dd>{usage.windowTokens.toLocaleString()} tokens</dd>
          <dt>Reserved for output</dt>
          <dd>{usage.reservedOutputTokens.toLocaleString()} tokens</dd>
        </dl>
        <small>
          {usage.accuracy === 'estimated' ? 'Estimated' : 'Measured'} at{' '}
          {new Date(usage.at).toLocaleTimeString()}. Includes instructions, tools and any compaction
          allowance. Excludes unsent edits.
        </small>
      </dialog>
    </span>
  );
}
