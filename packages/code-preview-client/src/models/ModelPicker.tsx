import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { reasoningLabel, type useCodeReasoning } from './Reasoning';
import './model-picker.css';

type PopoverProps = {
  label: string;
  trigger: ReactNode;
  children: ReactNode;
  disabled: boolean;
  enabled?: boolean;
  dropdown?: boolean;
  onOpenChange?: (open: boolean) => void;
};

// Native popovers escape the scrolling composer while staying inside a modal's focus scope.
export function TurnPopover({ label, trigger, disabled, enabled, children, onOpenChange, dropdown }: Readonly<PopoverProps>) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLFieldSetElement>(null);
  const [open, setOpen] = useState(false);

  useLayoutEffect(() => {
    const anchor = button.current;
    const popup = panel.current;
    if (!open || !popup || !anchor) return;
    if (disabled) {
      popup.hidePopover();
      return;
    }

    function place() {
      if (!anchor || !popup) return;
      const box = anchor.getBoundingClientRect();
      const margin = 8;
      const viewport = window.visualViewport;
      const x = viewport?.offsetLeft ?? 0;
      const y = viewport?.offsetTop ?? 0;
      const width = viewport?.width ?? window.innerWidth;
      const height = viewport?.height ?? window.innerHeight;
      if (dropdown) popup.style.setProperty('--dropdown-width', Math.min(box.width, width - margin * 2) + 'px');
      const left = Math.max(x + margin, Math.min(box.left, x + width - popup.offsetWidth - margin));
      const roomAbove = box.top - y - margin * 2;
      const roomBelow = y + height - box.bottom - margin * 2;
      if (dropdown) {
        // Keep tall lists out of layout, even when the soft keyboard reduces the viewport.
        const space = Math.max(roomAbove, roomBelow);
        const room = space >= 180 ? space : height - 2 * margin;
        popup.style.setProperty('--dropdown-room', Math.min(room, height - 2 * margin) + 'px');
      }
      const above = box.top - popup.offsetHeight - margin;
      const below = box.bottom + margin;
      const preferAbove = dropdown ? roomAbove > roomBelow : roomAbove >= popup.offsetHeight;
      const top = Math.max(y + margin, Math.min(preferAbove ? above : below,
        y + height - popup.offsetHeight - margin));
      popup.style.left = left + 'px';
      popup.style.top = top + 'px';
    }
    place();
    const observer = new ResizeObserver(place);
    observer.observe(popup);
    observer.observe(anchor);
    window.visualViewport?.addEventListener('resize', place);
    window.visualViewport?.addEventListener('scroll', place);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      observer.disconnect();
      window.visualViewport?.removeEventListener('resize', place);
      window.visualViewport?.removeEventListener('scroll', place);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open, disabled, dropdown]);

  return (
    <>
      <button
        type="button"
        className="code-choice"
        title={label}
        aria-label={label}
        aria-expanded={open}
        aria-controls={id}
        data-enabled={enabled}
        disabled={disabled}
        popoverTarget={id}
        ref={button}
      >
        {trigger}
      </button>
      <fieldset
        id={id}
        className="code-choice-panel"
        popover="auto"
        aria-label={label}
        ref={panel}
        onToggle={(event) => {
          const shown = event.newState === 'open';
          setOpen(shown);
          onOpenChange?.(shown);
        }}
      >
        {children}
      </fieldset>
    </>
  );
}

type PickerProps = {
  models: string[];
  model: string;
  reasoning: ReturnType<typeof useCodeReasoning>;
  disabled: boolean;
  onModel: (model: string) => void;
  onEffortChange?: () => void;
};

function modelName(model: string) {
  return model.slice(model.indexOf('/') + 1);
}

export function ModelPicker({ models, model, reasoning, disabled, onModel, onEffortChange }: Readonly<PickerProps>) {
  const [query, setQuery] = useState('');
  const field = useRef<HTMLInputElement>(null);
  const terms = query.trim().toLowerCase().split(/\s+/);
  const matches = models.filter((id) => terms.every((term) => id.toLowerCase().includes(term)));
  const level = reasoning.available ? reasoningLabel(reasoning.effort ?? '') : '';
  const duplicate = models.some((id) => id !== model && modelName(id) === modelName(model));
  const label = duplicate ? model : modelName(model);
  if (models.length < 2 && !reasoning.available) return <small title={model}>{label}</small>;
  return (
    <TurnPopover
      label={'Model and reasoning · ' + model + (level ? ' · ' + level : '')}
      onOpenChange={(open) => {
        if (!open) setQuery('');
        else if (window.matchMedia?.('(pointer: fine)').matches)
          field.current?.focus({ preventScroll: true });
      }}
      disabled={disabled}
      trigger={
        <>
          <span className="code-choice-name">{label}</span>
          {level && <span className="code-choice-effort">{level}</span>}
          <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
            <path d="m4 6 4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" />
          </svg>
        </>
      }
    >
      <div className="code-choice-heading">Model</div>
      {models.length > 1 && (
        <input
          className="code-model-search"
          type="search"
          placeholder="Search models or providers"
          aria-label="Search models or providers"
          ref={field}
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' && event.key !== 'ArrowDown') return;
            event.preventDefault();
            event.stopPropagation();
            if (event.nativeEvent.isComposing) return;
            const first = event.currentTarget.nextElementSibling?.querySelector('button');
            if (event.key === 'Enter' && matches.length === 1) first?.click();
            first?.focus();
          }}
        />
      )}
      <fieldset className="code-model-list" aria-label="GAIA model">
        {!matches.length && (
          <output className="code-choice-heading">
            No matching models
          </output>
        )}
        {matches.map((id) => (
          <button
            type="button"
            key={id}
            aria-pressed={id === model}
            onClick={() => {
              if (id !== model) onModel(id);
              setQuery('');
            }}
          >
            <span>{modelName(id)}</span>
            {id.includes('/') && <small>{id.slice(0, id.indexOf('/'))}</small>}
            <span aria-hidden="true">{model === id ? '✓' : ''}</span>
          </button>
        ))}
      </fieldset>
      {level && matches.includes(model) && (
        <>
          <div className="code-choice-heading">Reasoning effort</div>
          <div className="code-effort-hint">Auto uses the model’s default.</div>
          <fieldset className="code-effort-list" aria-label="Reasoning effort">
            {['', ...reasoning.levels].map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={(reasoning.effort ?? '') === value}
                title={value ? undefined : 'Use the model default'}
                onClick={(event) => {
                  if ((reasoning.effort ?? '') !== value) onEffortChange?.();
                  reasoning.set(value);
                  event.currentTarget.closest<HTMLElement>('[popover]')?.hidePopover?.();
                }}
              >
                {reasoningLabel(value)}
              </button>
            ))}
          </fieldset>
        </>
      )}
    </TurnPopover>
  );
}
