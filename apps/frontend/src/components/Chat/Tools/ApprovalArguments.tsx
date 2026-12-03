import { useState } from 'react';

export interface DisplayArguments {
  value: unknown;
  redactions: Array<{ path: string; reason: string }>;
  collapsed: Array<{ path: string; label?: string; reason: string }>;
}

type ArgumentRow = {
  key: string;
  value: unknown;
};

type ApprovalArgumentsProps = {
  displayArguments: DisplayArguments;
  title?: string;
  copyLabel?: string;
  maxVisibleRows?: number;
};

const formatArguments = (value: unknown) => JSON.stringify(value, null, 2);

const isRecord = (value: unknown): value is Record<string, unknown> => (
  value !== null && typeof value === 'object' && !Array.isArray(value)
);

const getTopLevelPath = (key: string) => `$.${key}`;

const getCollapsedField = (displayArguments: DisplayArguments, key: string) => (
  displayArguments.collapsed.find((field) => field.path === getTopLevelPath(key))
);

const isRedactedField = (displayArguments: DisplayArguments, key: string) => (
  displayArguments.redactions.some((redaction) => redaction.path === getTopLevelPath(key))
);

const formatDisplayValue = (value: unknown) => {
  if (value === null) {
    return 'null';
  }

  if (typeof value === 'string') {
    return value;
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }

  if (Array.isArray(value)) {
    return `${value.length} item${value.length === 1 ? '' : 's'}`;
  }

  if (isRecord(value)) {
    const fieldCount = Object.keys(value).length;
    return `${fieldCount} field${fieldCount === 1 ? '' : 's'}`;
  }

  return String(value);
};

const getArgumentRows = (displayArguments: DisplayArguments): ArgumentRow[] => {
  if (isRecord(displayArguments.value)) {
    return Object.entries(displayArguments.value).map(([key, value]) => ({ key, value }));
  }

  return [{ key: 'value', value: displayArguments.value }];
};

const isPriorityRow = (displayArguments: DisplayArguments, key: string) => (
  getCollapsedField(displayArguments, key) !== undefined || isRedactedField(displayArguments, key)
);

const getVisibleRows = (displayArguments: DisplayArguments, maxVisibleRows?: number) => {
  const rows = getArgumentRows(displayArguments);

  if (!maxVisibleRows || rows.length <= maxVisibleRows) {
    return { visibleRows: rows, hiddenRows: [] };
  }

  const visibleKeys = new Set(rows.slice(0, maxVisibleRows).map((row) => row.key));

  for (const row of rows) {
    if (isPriorityRow(displayArguments, row.key)) {
      visibleKeys.add(row.key);
    }
  }

  return {
    visibleRows: rows.filter((row) => visibleKeys.has(row.key)),
    hiddenRows: rows.filter((row) => !visibleKeys.has(row.key)),
  };
};

const CollapsedArgumentValue: React.FC<{ value: unknown }> = ({ value }) => (
  <details className="approval-message__argument-disclosure">
    <summary>Show value</summary>
    <div className="approval-message__argument-expanded-value">{formatDisplayValue(value)}</div>
  </details>
);

const ArgumentRowView: React.FC<{
  displayArguments: DisplayArguments;
  row: ArgumentRow;
}> = ({ displayArguments, row }) => {
  const collapsedField = getCollapsedField(displayArguments, row.key);
  const redacted = isRedactedField(displayArguments, row.key);

  return (
    <div className="approval-message__argument-row">
      <dt>{collapsedField?.label ?? row.key}</dt>
      <dd className={redacted ? 'approval-message__argument-value--redacted' : undefined}>
        {collapsedField ? <CollapsedArgumentValue value={row.value} /> : formatDisplayValue(row.value)}
      </dd>
    </div>
  );
};

const ApprovalArguments: React.FC<ApprovalArgumentsProps> = ({
  displayArguments,
  title = 'Arguments',
  copyLabel = 'Copy sanitized arguments as JSON',
  maxVisibleRows,
}) => {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const formattedArguments = formatArguments(displayArguments.value);
  const redactionCount = displayArguments.redactions.length;
  const collapsedCount = displayArguments.collapsed.length;
  const { visibleRows, hiddenRows } = getVisibleRows(displayArguments, maxVisibleRows);

  const copyArguments = async () => {
    try {
      await navigator.clipboard.writeText(formattedArguments);
      setCopyState('copied');
    } catch {
      setCopyState('failed');
    }
  };

  return (
    <section className="approval-message__arguments" aria-label="Tool arguments">
      <div className="approval-message__argument-toolbar">
        <div>
          <div className="approval-message__argument-title">{title}</div>
          <div className="approval-message__argument-badges" aria-label="Argument safety summary">
            {redactionCount > 0 && (
              <span className="approval-message__argument-badge">
                {redactionCount} redacted
              </span>
            )}
            {collapsedCount > 0 && (
              <span className="approval-message__argument-badge">
                {collapsedCount} collapsed
              </span>
            )}
          </div>
        </div>
        <button
          type="button"
          className="approval-message__copy-button"
          aria-label={copyLabel}
          onClick={copyArguments}
        >
          {copyState === 'copied' ? 'Copied' : copyState === 'failed' ? 'Copy failed' : 'Copy'}
        </button>
      </div>

      <dl className="approval-message__argument-list">
        {visibleRows.map((row) => (
          <ArgumentRowView key={row.key} displayArguments={displayArguments} row={row} />
        ))}
      </dl>

      {hiddenRows.length > 0 && (
        <details className="approval-message__argument-overflow">
          <summary>Show {hiddenRows.length} more</summary>
          <dl className="approval-message__argument-list">
            {hiddenRows.map((row) => (
              <ArgumentRowView key={row.key} displayArguments={displayArguments} row={row} />
            ))}
          </dl>
        </details>
      )}

      <details className="approval-message__payload">
        <summary>JSON details</summary>
        <pre>{formattedArguments}</pre>
      </details>
    </section>
  );
};

export default ApprovalArguments;
