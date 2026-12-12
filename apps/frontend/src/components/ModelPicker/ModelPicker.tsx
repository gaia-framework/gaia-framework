import { useMemo, useRef } from 'react';
import { Autocomplete } from '@mui/material';
import type { LLMInfo } from '@gaia-framework/browser-sdk';
import { useTheme } from '../../hooks/useTheme';
import './ModelPicker.css';

interface ModelPickerProps {
  id: string;
  models: readonly string[];
  modelCatalog?: readonly LLMInfo[];
  value: string;
  onChange: (modelId: string) => void;
  defaultLabel?: string;
  savedLabel?: string;
  placeholder?: string;
  ariaLabel?: string;
  disabled?: boolean;
  loading?: boolean;
  required?: boolean;
}

const SEARCH_THRESHOLD = 12;

function modelChoiceLabel(id: string, info: LLMInfo | undefined, duplicates: ReadonlySet<string>) {
  const name = info?.displayName || id;
  if (!duplicates.has(name)) return name;
  return `${name} · ${info?.provider || id.split('/')[0]}`;
}

export default function ModelPicker({
  id, models, modelCatalog, value, onChange, defaultLabel, savedLabel,
  placeholder = 'Search models or providers', ariaLabel, disabled, loading, required,
}: Readonly<ModelPickerProps>) {
  const field = useRef<HTMLDivElement>(null);
  const { theme } = useTheme();
  const catalog = useMemo(() => new Map(modelCatalog?.map(model => [model.id, model])), [modelCatalog]);
  const choices = useMemo(() => {
    const ids = [...new Set(models)];
    const missing = Boolean(value) && !ids.includes(value);
    if (missing) ids.unshift(value);
    if (defaultLabel) ids.unshift('');

    const names = new Set<string>();
    const duplicates = new Set<string>();
    for (const modelId of ids) {
      const name = catalog.get(modelId)?.displayName || modelId;
      if (names.has(name)) duplicates.add(name);
      names.add(name);
    }

    return ids.map(modelId => {
      const info = catalog.get(modelId);
      const unlisted = missing && modelId === value;
      const label = modelId ? modelChoiceLabel(modelId, info, duplicates) : defaultLabel ?? '';
      return {
        id: modelId,
        label: unlisted && savedLabel ? `${label} ${savedLabel}` : label,
        provider: info?.provider,
        disabled: unlisted && !savedLabel,
      };
    });
  }, [models, catalog, value, defaultLabel, savedLabel]);

  if (models.length < SEARCH_THRESHOLD) {
    return (
      <select
        className="form-select"
        id={id}
        aria-label={ariaLabel}
        value={value}
        disabled={disabled}
        required={required}
        onChange={event => onChange(event.target.value)}
      >
        {choices.map(choice => (
          <option key={choice.id} value={choice.id} disabled={choice.disabled}>{choice.label}</option>
        ))}
      </select>
    );
  }

  return (
    <div ref={field} className="model-picker">
      <Autocomplete
        id={id}
        options={choices}
        value={choices.find(choice => choice.id === value) ?? null}
        openOnFocus
        blurOnSelect
        disableClearable={Boolean(value || defaultLabel)}
        disabled={disabled}
        loading={loading}
        loadingText="Loading models…"
        noOptionsText="No matching models"
        getOptionKey={choice => choice.id}
        getOptionLabel={choice => choice.label}
        getOptionDisabled={choice => choice.disabled}
        isOptionEqualToValue={(left, right) => left.id === right.id}
        filterOptions={(options, state) => {
          const query = state.inputValue.trim().toLocaleLowerCase();
          return query ? options.filter(choice =>
            [choice.id, choice.label, choice.provider].some(term => term?.toLocaleLowerCase().includes(query))
          ) : options;
        }}
        onChange={(_, choice) => { if (choice) onChange(choice.id); }}
        onKeyDown={event => {
          // Let MUI select a highlighted model without implicitly saving the surrounding form.
          if (event.key === 'Enter' && event.target instanceof HTMLInputElement && !event.nativeEvent.isComposing) {
            event.preventDefault();
          }
        }}
        slotProps={{
          popper: {
            className: `model-picker-menu ${theme}`,
            container: () => field.current?.closest<HTMLElement>('.modal') ?? document.body,
          },
        }}
        renderInput={({ slotProps }) => (
          <div ref={slotProps.input.ref} className="model-picker-input" onMouseDown={slotProps.input.onMouseDown}>
            <input {...slotProps.htmlInput} className="form-control" aria-label={ariaLabel}
              placeholder={placeholder} required={required} />
            {slotProps.input.endAdornment}
          </div>
        )}
        renderOption={({ key, ...attributes }, choice) => (
          <li key={key} {...attributes}>
            <span>{choice.label}</span>
            {choice.id && choice.label !== choice.id && <small>{choice.id}</small>}
          </li>
        )}
      />
    </div>
  );
}
