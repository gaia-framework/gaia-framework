import { useId, useMemo, useState } from 'react';
import type { KeyboardEvent, MouseEvent } from 'react';
import { Popover } from '@mui/material';
import type { LLMInfo } from '@gaia-framework/browser-sdk';
import { useTheme } from '../../../hooks/useTheme';
import './GenerationSettingsMenu.css';

interface GenerationSettingsMenuProps {
  models: readonly string[];
  modelCatalog: readonly LLMInfo[];
  selectedModel?: string;
  selectedEffort?: string;
  allowedEfforts: readonly string[];
  modelSelectionDisabled: boolean;
  effortSelectionDisabled: boolean;
  modelLocked: boolean;
  onModelChange: (model: string) => void;
  onEffortChange: (effort: string) => void;
  delegation?: {
    enabled: boolean;
    onChange: (enabled: boolean) => void;
  };
}

interface ModelChoice {
  id: string;
  provider: string;
  displayName: string;
  detail: string;
}

const reasoningEffortLabels: Readonly<Record<string, string>> = {
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
};

export const formatReasoningEffortLabel = (effort: string): string => (
  reasoningEffortLabels[effort] ?? effort
);

const fallbackModelName = (model: string): string => (
  model.split('/').filter(Boolean).at(-1) ?? model
);

const routeLabel = (model: string): string | undefined => {
  if (model.startsWith('ollama/')) return 'Ollama (local)';
  if (model.startsWith('ollama-cloud/')) return 'Ollama Cloud';
  if (model.startsWith('opencode/')) return 'OpenCode';
  return undefined;
};

const fallbackProviderName = (model: string): string => {
  const provider = model.split('/').filter(Boolean)[0];
  return provider ? provider.charAt(0).toUpperCase() + provider.slice(1) : 'Other';
};

const focusRelativeModelOption = (
  event: KeyboardEvent<HTMLButtonElement>,
  direction: 1 | -1,
): void => {
  event.preventDefault();
  const options = Array.from(
    event.currentTarget
      .closest('[data-generation-model-list]')
      ?.querySelectorAll<HTMLButtonElement>('[data-generation-model-option]') ?? [],
  );
  const currentIndex = options.indexOf(event.currentTarget);
  options[(currentIndex + direction + options.length) % options.length]?.focus();
};

const GenerationSettingsMenu = ({
  models,
  modelCatalog,
  selectedModel,
  selectedEffort,
  allowedEfforts,
  modelSelectionDisabled,
  effortSelectionDisabled,
  modelLocked,
  onModelChange,
  onEffortChange,
  delegation,
}: GenerationSettingsMenuProps) => {
  const { theme } = useTheme();
  const menuId = useId();
  const [anchorElement, setAnchorElement] = useState<HTMLButtonElement | null>(null);
  const [query, setQuery] = useState('');
  const isOpen = Boolean(anchorElement);
  const catalogById = useMemo(
    () => new Map(modelCatalog.map(model => [model.id, model])),
    [modelCatalog],
  );
  const modelChoices = useMemo<ModelChoice[]>(() => [...new Set(models)].map(id => {
    const metadata = catalogById.get(id);
    return {
      id,
      provider: routeLabel(id) ?? (metadata?.provider || fallbackProviderName(id)),
      displayName: metadata?.displayName || metadata?.providerModel || fallbackModelName(id),
      detail: id,
    };
  }), [catalogById, models]);
  const selectedMetadata = selectedModel ? catalogById.get(selectedModel) : undefined;
  const selectedModelName = selectedMetadata?.displayName
    || selectedMetadata?.providerModel
    || (selectedModel ? fallbackModelName(selectedModel) : 'Saved conversation model');
  const selectedProvider = selectedModel && routeLabel(selectedModel);
  const selectedModelLabel = selectedProvider ? `${selectedModelName} · ${selectedProvider}` : selectedModelName;
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const filteredChoices = normalizedQuery
    ? modelChoices.filter(choice => (
      choice.id.toLocaleLowerCase().includes(normalizedQuery)
      || choice.displayName.toLocaleLowerCase().includes(normalizedQuery)
      || choice.provider.toLocaleLowerCase().includes(normalizedQuery)
    ))
    : modelChoices;
  const groupedChoices = filteredChoices.reduce<Map<string, ModelChoice[]>>((groups, choice) => {
    const group = groups.get(choice.provider) ?? [];
    group.push(choice);
    groups.set(choice.provider, group);
    return groups;
  }, new Map());
  const canSelectEffort = allowedEfforts.length > 0;
  const triggerDisabled = modelSelectionDisabled
    && (!canSelectEffort || effortSelectionDisabled)
    && !delegation;

  const openMenu = (event: MouseEvent<HTMLButtonElement>) => {
    if (!triggerDisabled) {
      setAnchorElement(event.currentTarget);
    }
  };

  const closeMenu = () => {
    setAnchorElement(null);
    setQuery('');
  };

  const focusFirstModelOption = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'ArrowDown') {
      return;
    }

    event.preventDefault();
    document
      .getElementById(menuId)
      ?.querySelector<HTMLButtonElement>('[data-generation-model-option]')
      ?.focus();
  };

  return (
    <>
      <button
        type="button"
        className="generation-settings-trigger"
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        aria-controls={isOpen ? menuId : undefined}
        aria-label={[
          `Generation settings: ${selectedModelLabel}`,
          canSelectEffort
            ? `effort ${selectedEffort ? formatReasoningEffortLabel(selectedEffort) : 'Default'}`
            : undefined,
          modelLocked ? 'model controlled by assistant' : undefined,
          delegation?.enabled ? 'subagents enabled' : undefined,
        ].filter(Boolean).join(', ')}
        disabled={triggerDisabled}
        title="Chat settings"
        onClick={openMenu}
      >
        <span className="generation-settings-trigger__model">{selectedModelLabel}</span>
        {canSelectEffort && (
          <span className="generation-settings-trigger__effort">
            {selectedEffort ? formatReasoningEffortLabel(selectedEffort) : 'Default'}
          </span>
        )}
        {modelLocked && <span className="generation-settings-trigger__lock" aria-hidden="true">Locked</span>}
        {!triggerDisabled && <span className="generation-settings-trigger__chevron" aria-hidden="true" />}
      </button>

      <Popover
        open={isOpen}
        anchorEl={anchorElement}
        onClose={closeMenu}
        anchorOrigin={{ vertical: 'top', horizontal: 'right' }}
        transformOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        marginThreshold={12}
        slotProps={{
          paper: {
            className: `generation-settings-popover ${theme}`,
          },
        }}
      >
        <div
          id={menuId}
          className="generation-settings-menu"
          role="dialog"
          aria-label="Chat settings"
        >
          <div className="generation-settings-menu__header">
            <div>
              <h2>Chat settings</h2>
              <p>Choose how GAIA should respond.</p>
            </div>
            <button type="button" className="generation-settings-menu__done" onClick={closeMenu}>
              Done
            </button>
          </div>

          {delegation && (
            <section className="generation-settings-menu__section generation-settings-menu__delegation">
              <label className="generation-settings-delegation" htmlFor={`${menuId}-delegation`}>
                <span>
                  <strong id={`${menuId}-delegation-label`}>Allow subagents</strong>
                  <small id={`${menuId}-delegation-description`}>
                    Let GAIA delegate tasks to separate workers in this conversation.
                  </small>
                </span>
                <input
                  id={`${menuId}-delegation`}
                  type="checkbox"
                  role="switch"
                  checked={delegation.enabled}
                  aria-labelledby={`${menuId}-delegation-label`}
                  aria-describedby={`${menuId}-delegation-description`}
                  onChange={event => delegation.onChange(event.target.checked)}
                />
              </label>
            </section>
          )}

          <section className="generation-settings-menu__section" aria-labelledby={`${menuId}-model-heading`}>
            <div className="generation-settings-menu__section-heading">
              <h3 id={`${menuId}-model-heading`}>Model</h3>
              {modelLocked && <span>Controlled by assistant</span>}
            </div>

            {modelLocked ? (
              <div className="generation-settings-menu__locked-model">
                <span>{selectedModelLabel}</span>
                <small>{selectedModel}</small>
              </div>
            ) : (
              <>
                <label className="generation-settings-search">
                  <span className="visually-hidden">Search models</span>
                  <input
                    type="search"
                    value={query}
                    placeholder="Search models or providers"
                    onChange={event => setQuery(event.target.value)}
                    onKeyDown={focusFirstModelOption}
                    autoFocus
                  />
                </label>

                <div
                  className="generation-settings-model-list"
                  role="listbox"
                  aria-label="Models"
                  data-generation-model-list
                >
                  {[...groupedChoices.entries()].map(([provider, choices]) => (
                    <div className="generation-settings-model-group" role="group" aria-label={provider} key={provider}>
                      <div className="generation-settings-model-group__label">{provider}</div>
                      {choices.map(choice => {
                        const selected = choice.id === selectedModel;
                        return (
                          <button
                            type="button"
                            role="option"
                            aria-selected={selected}
                            className="generation-settings-model-option"
                            data-generation-model-option
                            key={choice.id}
                            disabled={modelSelectionDisabled}
                            onClick={() => onModelChange(choice.id)}
                            onKeyDown={event => {
                              if (event.key === 'ArrowDown') focusRelativeModelOption(event, 1);
                              if (event.key === 'ArrowUp') focusRelativeModelOption(event, -1);
                            }}
                          >
                            <span className="generation-settings-model-option__copy">
                              <strong>{choice.displayName}</strong>
                              <small>{choice.detail}</small>
                            </span>
                            {selected && <span className="generation-settings-model-option__check" aria-hidden="true">✓</span>}
                          </button>
                        );
                      })}
                    </div>
                  ))}
                  {filteredChoices.length === 0 && (
                    <div className="generation-settings-menu__empty">No matching models.</div>
                  )}
                </div>
              </>
            )}
          </section>

          {canSelectEffort && (
            <section className="generation-settings-menu__section generation-settings-menu__effort"
              aria-labelledby={`${menuId}-effort-heading`}>
              <div className="generation-settings-menu__section-heading">
                <h3 id={`${menuId}-effort-heading`}>Reasoning effort</h3>
                <span>Higher effort may take longer.</span>
              </div>
              <div className="generation-settings-effort-options" role="radiogroup" aria-label="Reasoning effort">
                {['', ...allowedEfforts].map(effort => {
                  const selected = (selectedEffort ?? '') === effort;
                  return (
                    <button
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      className="generation-settings-effort-option"
                      key={effort || 'default'}
                      disabled={effortSelectionDisabled}
                      onClick={() => onEffortChange(effort)}
                    >
                      {effort ? formatReasoningEffortLabel(effort) : 'Default'}
                    </button>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      </Popover>
    </>
  );
};

export default GenerationSettingsMenu;
