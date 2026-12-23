import type { DelegationSettings } from '@gaia-framework/browser-sdk';
import { TeamSettings } from '../Subagents/TeamSettings';
import { hostedModelRouteLabel } from '../../../utils/hostedModelRoute';
import { useId, useMemo, useState } from 'react';
import type { KeyboardEvent, MouseEvent, ReactNode } from 'react';
import { Popover } from '@mui/material';
import type { LLMInfo } from '@gaia-framework/browser-sdk';
import type { ModelCatalogStatus } from '../../../contexts/ModelsContext';
import { useTheme } from '../../../hooks/useTheme';
import './GenerationSettingsMenu.css';

interface GenerationSettingsMenuProps {
  models: readonly string[];
  modelCatalog: readonly LLMInfo[];
  catalogStatus?: ModelCatalogStatus;
  onRetryCatalog?: () => void;
  selectedModel?: string;
  selectedEffort?: string;
  allowedEfforts: readonly string[];
  modelSelectionDisabled: boolean;
  effortSelectionDisabled: boolean;
  modelLocked: boolean;
  onModelChange: (model: string) => void;
  onEffortChange: (effort: string) => void;
  processing?: ReactNode;
  delegation?: {
    enabled: boolean;
    onChange: (enabled: boolean) => void;
    preference?: DelegationSettings;
    onPreference?: (value: DelegationSettings) => void;
  };
}

interface ModelChoice {
  id: string;
  provider: string;
  displayName: string;
  detail: string;
  adjustable: boolean;
}

const reasoningEffortLabels: Readonly<Record<string, string>> = {
  none: 'None',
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
  return hostedModelRouteLabel(model);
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
  catalogStatus = 'ready',
  onRetryCatalog,
  selectedModel,
  selectedEffort,
  allowedEfforts,
  modelSelectionDisabled,
  effortSelectionDisabled,
  modelLocked,
  onModelChange,
  onEffortChange,
  processing,
  delegation,
}: GenerationSettingsMenuProps) => {
  const { theme } = useTheme();
  const menuId = useId();
  const [anchorElement, setAnchorElement] = useState<HTMLButtonElement | null>(null);
  const [query, setQuery] = useState('');
  const [adjustableOnly, setAdjustableOnly] = useState(false);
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
      adjustable: Boolean(metadata?.supportedReasoningEfforts?.length),
    };
  }), [catalogById, models]);
  const selectedMetadata = selectedModel ? catalogById.get(selectedModel) : undefined;
  const selectedModelName = selectedMetadata?.displayName
    || selectedMetadata?.providerModel
    || (selectedModel ? fallbackModelName(selectedModel) : 'Saved conversation model');
  const selectedProvider = selectedModel && routeLabel(selectedModel);
  const selectedModelLabel = selectedProvider ? `${selectedModelName} · ${selectedProvider}` : selectedModelName;
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const canFilterEffort = modelChoices.some(choice => choice.adjustable);
  const filteredChoices = useMemo(() => modelChoices.filter(choice => {
    if (canFilterEffort && adjustableOnly && !choice.adjustable) return false;
    return !normalizedQuery
      || choice.id.toLocaleLowerCase().includes(normalizedQuery)
      || choice.displayName.toLocaleLowerCase().includes(normalizedQuery)
      || choice.provider.toLocaleLowerCase().includes(normalizedQuery);
  }), [modelChoices, canFilterEffort, adjustableOnly, normalizedQuery]);
  const tabStop = filteredChoices.find(choice => choice.id === selectedModel) ?? filteredChoices[0];
  const groupedChoices = filteredChoices.reduce<Map<string, ModelChoice[]>>((groups, choice) => {
    const group = groups.get(choice.provider) ?? [];
    group.push(choice);
    groups.set(choice.provider, group);
    return groups;
  }, new Map());
  const canSelectEffort = allowedEfforts.length > 0;
  const selectionUnavailable = Boolean(selectedModel && models.length && !models.includes(selectedModel));
  const emptyCatalog = modelChoices.length === 0;
  const triggerDisabled = modelSelectionDisabled
    && (!canSelectEffort || effortSelectionDisabled)
    && !(modelLocked && (emptyCatalog || selectionUnavailable))
    && !delegation && !processing;

  const openMenu = (event: MouseEvent<HTMLButtonElement>) => {
    if (!triggerDisabled) {
      setAnchorElement(event.currentTarget);
    }
  };

  const closeMenu = () => {
    setAnchorElement(null);
    setQuery('');
    setAdjustableOnly(false);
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

  const delegationSwitch = delegation && (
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
  );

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
          selectionUnavailable ? 'model unavailable' : undefined,
          delegation?.enabled && (delegation.preference?.mode === 'team' ? 'agent teams enabled' : 'subagents enabled'),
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
              {delegation.preference && delegation.onPreference ? (
                <TeamSettings compact value={delegation.preference} onChange={delegation.onPreference}>
                  {delegationSwitch}
                </TeamSettings>
              ) : delegationSwitch}
            </section>
          )}

          <section
            className="generation-settings-menu__section generation-settings-menu__models"
            aria-labelledby={`${menuId}-model-heading`}
          >
            <div className="generation-settings-menu__section-heading">
              <h3 id={`${menuId}-model-heading`}>Model</h3>
              {modelLocked && <span>Controlled by assistant</span>}
              {!modelLocked && canFilterEffort && (
                <label className="generation-settings-filter">
                  <input
                    type="checkbox"
                    checked={adjustableOnly}
                    onChange={event => setAdjustableOnly(event.target.checked)}
                  />
                  Adjustable reasoning only
                </label>
              )}
            </div>

            {modelLocked && (
              <div className="generation-settings-menu__locked-model">
                <span>{selectedModelLabel}</span>
                <small>{selectedModel}</small>
              </div>
            )}
            {emptyCatalog && (
              <div className="generation-settings-menu__empty" role="status">
                {catalogStatus === 'loading' && 'Loading models…'}
                {catalogStatus === 'error' && 'Couldn’t load chat models.'}
                {catalogStatus === 'ready' && 'No chat models are available on this server.'}
                {catalogStatus !== 'loading' && onRetryCatalog && (
                  <button type="button" className="generation-settings-menu__done" onClick={onRetryCatalog}>
                    Try again
                  </button>
                )}
              </div>
            )}
            {!emptyCatalog && !modelLocked && (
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
                  {isOpen && [...groupedChoices.entries()].map(([provider, choices]) => (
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
                            tabIndex={choice === tabStop ? 0 : -1}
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
                </div>
                {filteredChoices.length === 0 && (
                  <div className="generation-settings-menu__empty" role="status">No matching models.</div>
                )}
              </>
            )}
          </section>

          {selectionUnavailable && (
            <div className="generation-settings-menu__notice" role="status">
              {catalogStatus === 'loading' && 'Refreshing models…'}
              {catalogStatus === 'error' && 'Couldn’t refresh chat models.'}
              {catalogStatus === 'ready' && (
                modelLocked
                  ? 'This assistant’s model is unavailable.'
                  : 'The selected model is unavailable. Choose another model or refresh the list.'
              )}
              {catalogStatus !== 'loading' && onRetryCatalog && (
                <button type="button" className="generation-settings-menu__done" onClick={onRetryCatalog}>
                  Refresh models
                </button>
              )}
            </div>
          )}
          {selectedMetadata && !canSelectEffort && !selectionUnavailable && (
            <div className="generation-settings-menu__notice" role="status">
              This model doesn’t offer adjustable reasoning effort.
            </div>
          )}
          {processing}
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
