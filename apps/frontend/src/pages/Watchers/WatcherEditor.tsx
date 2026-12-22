import { useRef, useState, type FormEvent } from 'react';
import { Alert, Button, Form, Modal } from 'react-bootstrap';
import type { CreateWatcherParams, UpdateWatcherParams, Watcher, WatcherComparison, WatcherSchedule } from '@gaia-framework/browser-sdk';
import { useTheme } from '../../hooks/useTheme';
import { useConversation } from '../../hooks/useConversation';
import { isPresentationName } from '../../utils/toolPresentation';
import WatcherSourceFields, { type SourceFields } from './WatcherSourceFields';

interface EditorProps {
  watcher?: Watcher;
  watchAgain: boolean;
  onCreate: (input: CreateWatcherParams) => Promise<void>;
  onUpdate: (input: UpdateWatcherParams) => Promise<void>;
  onClose: () => void;
}

function initialSource(watcher?: Watcher): SourceFields {
  const source = watcher?.observe;
  return {
    kind: source?.kind === 'device_event' ? 'device_event' : 'tool',
    functionName: source?.kind === 'tool' ? source.function : '',
    argumentsText: JSON.stringify(source?.kind === 'tool' ? source.arguments : {}, null, 2),
    deviceId: source?.kind === 'device_event' ? source.deviceId : '',
    eventType: source?.kind === 'device_event' ? source.eventType : '',
    streamKey: source?.kind === 'device_event' ? source.streamKey || '' : '',
  };
}

function observation(source: SourceFields): CreateWatcherParams['observe'] {
  if (source.kind === 'device_event') {
    return {
      kind: 'device_event',
      deviceId: source.deviceId,
      eventType: source.eventType,
      ...(source.streamKey.trim() && { streamKey: source.streamKey.trim() }),
    };
  }

  let args: unknown;
  try {
    args = JSON.parse(source.argumentsText);
  } catch {
    throw new Error('Function arguments must be a valid JSON object.');
  }

  if (args === null || Array.isArray(args) || typeof args !== 'object') {
    throw new Error('Function arguments must be a JSON object.');
  }

  if (!source.functionName.trim() || isPresentationName(source.functionName)) throw new Error('Choose a function from the list.');
  return { kind: 'tool', function: source.functionName.trim(), arguments: args as Record<string, unknown> };
}

function compareValue(operator: WatcherComparison['operator'], input: string): WatcherComparison['value'] {
  if (operator === 'equals') {
    try {
      const value: unknown = JSON.parse(input);
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
    } catch {
      // Plain text is a valid equality operand.
    }

    return input;
  }

  const value = Number(input);
  if (!input.trim() || !Number.isFinite(value)) throw new Error('Enter a number for the comparison.');
  return value;
}

export default function WatcherEditor({ watcher, watchAgain, onCreate, onUpdate, onClose }: Readonly<EditorProps>) {
  const editing = Boolean(watcher) && !watchAgain;
  const { theme } = useTheme();
  const { conversations } = useConversation();
  const [conversationId, setConversationId] = useState(watcher?.conversationId || '');
  const [lookups, setLookups] = useState(watcher?.lookupTools?.join(', ') || '');
  const [actions, setActions] = useState(watcher?.actionTools?.join(', ') || '');
  const [name, setName] = useState(watcher?.name || '');
  const [instruction, setInstruction] = useState(watcher?.instruction || '');
  const [source, setSource] = useState(() => initialSource(watcher));
  const originalSchedule = watcher?.schedule;
  const calendar = originalSchedule && 'recurrenceRule' in originalSchedule ? originalSchedule : undefined;
  const [scheduleType, setScheduleType] = useState(calendar ? 'custom' :
    source.kind === 'device_event' && !originalSchedule ? 'event' : 'interval');
  const [seconds, setSeconds] = useState(originalSchedule && 'intervalSeconds' in originalSchedule ? originalSchedule.intervalSeconds : 300);
  const [unit, setUnit] = useState(seconds % 3600 === 0 ? 3600 : seconds % 60 === 0 ? 60 : 1);
  const [dailyTime, setDailyTime] = useState('09:00');
  const [timezone, setTimezone] = useState(calendar?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
  const [cron, setCron] = useState(calendar?.recurrenceRule || '');
  const [repeat, setRepeat] = useState<CreateWatcherParams['repeat']>(watcher?.repeat || 'once');
  const [cooldown, setCooldown] = useState(watcher?.cooldownSeconds ?? 0);
  const [behavior, setBehavior] = useState<CreateWatcherParams['matchBehavior']>(watcher?.matchBehavior || 'condition');
  const [firstCheck, setFirstCheck] = useState<CreateWatcherParams['firstCheck']>(watchAgain ? 'baseline' : watcher?.firstCheck || 'evaluate');
  const [onMatch, setOnMatch] = useState<CreateWatcherParams['onMatch']>(watcher?.onMatch || 'notify');
  const [compare, setCompare] = useState(Boolean(watcher?.comparison));
  const [field, setField] = useState(watcher?.comparison?.field || '');
  const [operator, setOperator] = useState<WatcherComparison['operator']>(watcher?.comparison?.operator || 'below');
  const [threshold, setThreshold] = useState(watcher?.comparison ? JSON.stringify(watcher.comparison.value) : '');
  const [measurementUnit, setMeasurementUnit] = useState(watcher?.comparison?.unit || '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const submitting = useRef(false);

  function schedule(): WatcherSchedule | undefined {
    if (scheduleType === 'event') return undefined;
    if (scheduleType === 'interval') return { intervalSeconds: seconds };

    const [hour, minute] = dailyTime.split(':').map(Number);
    return { recurrenceRule: scheduleType === 'custom' ? cron.trim() : `0 ${minute} ${hour} * * *`, timezone: timezone.trim() };
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (submitting.current) return;

    submitting.current = true;
    setSaving(true);
    setError('');

    try {
      if (editing && watcher?.name && !name.trim()) throw new Error('Enter a name to replace the current watcher name.');
      const input: CreateWatcherParams = {
        ...(name.trim() && { name: name.trim() }),
        instruction: instruction.trim(),
        observe: observation(source),
        ...(!editing && conversationId && { conversationId }),
        ...(watchAgain && watcher?.model && { model: watcher.model }),
        ...((lookups.trim() || watcher?.lookupTools) && { lookupTools: functionNames(lookups) }),
        ...((actions.trim() || watcher?.actionTools) && { actionTools: onMatch === 'run' ? functionNames(actions) : [] }),
        schedule: schedule(),
        repeat, matchBehavior: behavior, firstCheck, onMatch,
        ...((cooldown || watcher?.cooldownSeconds !== undefined) && { cooldownSeconds: watchAgain || repeat === 'ongoing' ? cooldown : 0 }),
        ...(compare && { comparison: {
          field: field.trim(), operator, value: compareValue(operator, threshold),
          ...(measurementUnit.trim() && { unit: measurementUnit.trim() }),
        } }),
      };

      if (editing && watcher) {
        const originalSource = watcher.observe.kind === 'tool' && isPresentationName(watcher.observe.function)
          ? undefined : observation(initialSource(watcher));
        const changed = Object.entries(input).filter(([key, value]) =>
          JSON.stringify(value) !== JSON.stringify(key === 'observe' ? originalSource : watcher[key as keyof CreateWatcherParams]));
        const patch: UpdateWatcherParams = Object.fromEntries(changed);
        if (watcher.comparison && !compare) patch.comparison = null;
        if (watcher.schedule && !input.schedule) patch.schedule = null;
        if (Object.keys(patch).length) await onUpdate(patch);
      } else {
        await onCreate(input);
      }

      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to save the watcher.');
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  }

  return (
    <Modal show centered scrollable size="lg" fullscreen="sm-down" data-bs-theme={theme} aria-labelledby="watcher-editor-title"
      onHide={() => { if (!saving) onClose(); }}>
      <Modal.Header closeButton={!saving}>
        <Modal.Title id="watcher-editor-title">{watchAgain ? 'Watch again' : editing ? 'Edit watcher' : 'New watcher'}</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <Form id="watcher-form" onSubmit={event => void submit(event)}>
          <fieldset disabled={saving} className="watcher-fields">
            {watchAgain && <p className="mb-0 text-body-secondary">The new watcher starts with a quiet baseline. The original keeps its history.</p>}
            {editing && watcher?.status === 'completed' && <p className="mb-0 text-body-secondary">Edits keep this watcher completed.</p>}
            <Form.Group controlId="watcher-name">
              <Form.Label>Name (optional)</Form.Label>
              <Form.Control placeholder="Inventory alert" value={name} onChange={event => setName(event.target.value)} />
            </Form.Group>
            <Form.Group controlId="watcher-instruction">
              <Form.Label>What should GAIA watch for?</Form.Label>
              <Form.Control as="textarea" required rows={2} value={instruction}
                placeholder="Notify me when fewer than 10 units remain."
                onChange={event => setInstruction(event.target.value)} />
            </Form.Group>

            <h3 className="watcher-section">What to check</h3>
            <WatcherSourceFields source={source} onChange={next => {
              if (next.kind !== source.kind) setScheduleType(next.kind === 'device_event' ? 'event' : 'interval');
              setSource(next);
            }} />

            <h3 className="watcher-section">Timing</h3>
            <Form.Group controlId="watcher-cadence">
              <Form.Label>Check schedule</Form.Label>
              <Form.Select value={scheduleType} onChange={event => setScheduleType(event.target.value)}>
                {source.kind === 'device_event' && <option value="event">On each device event</option>}
                <option value="interval">At an interval</option>
                <option value="daily">Daily</option>
                <option value="custom">Cron expression</option>
              </Form.Select>
            </Form.Group>
            {scheduleType === 'interval' ? (
              <Form.Group controlId="watcher-interval">
                <Form.Label>Check every</Form.Label>
                <div className="d-flex gap-2">
                  <Form.Control type="number" min={1} step={1} required value={seconds ? seconds / unit : ''}
                    onChange={event => setSeconds(Number(event.target.value) * unit)} />
                  <Form.Select aria-label="Interval unit" value={unit} onChange={event => {
                    const nextUnit = Number(event.target.value);
                    setSeconds(seconds / unit * nextUnit);
                    setUnit(nextUnit);
                  }}>
                    <option value={1}>seconds</option><option value={60}>minutes</option><option value={3600}>hours</option>
                  </Form.Select>
                </div>
              </Form.Group>
            ) : scheduleType !== 'event' && (
              <div className="watcher-field-pair">
                {scheduleType === 'daily' ? (
                  <Form.Group controlId="watcher-daily-time">
                    <Form.Label>Time of day</Form.Label>
                    <Form.Control type="time" required value={dailyTime} onChange={event => setDailyTime(event.target.value)} />
                  </Form.Group>
                ) : (
                  <Form.Group controlId="watcher-cron">
                    <Form.Label>Cron expression</Form.Label>
                    <Form.Control required value={cron} onChange={event => setCron(event.target.value)} />
                  </Form.Group>
                )}
                <Form.Group controlId="watcher-timezone">
                  <Form.Label>Time zone</Form.Label>
                  <Form.Control required value={timezone} onChange={event => setTimezone(event.target.value)} />
                </Form.Group>
              </div>
            )}

            <h3 className="watcher-section">When the condition is met</h3>
            <div className="watcher-field-pair">
              <Form.Group controlId="watcher-repeat">
                <Form.Label>After a match</Form.Label>
                <Form.Select value={repeat} onChange={event => setRepeat(event.target.value as typeof repeat)}>
                  <option value="once">Finish this watcher</option><option value="ongoing">Keep watching</option>
                </Form.Select>
              </Form.Group>
              <Form.Group controlId="watcher-on-match">
                <Form.Label>Action</Form.Label>
                <Form.Select value={onMatch} onChange={event => setOnMatch(event.target.value as typeof onMatch)}>
                  <option value="notify">Notify me</option>
                  <option value="run" disabled={editing && !conversationId}>Start a GAIA Run</option>
                </Form.Select>
              </Form.Group>
            </div>
            <Form.Group controlId="watcher-conversation">
              <Form.Label>Conversation{onMatch === 'run' || lookups.trim() ? '' : ' (optional)'}</Form.Label>
              <Form.Select value={conversationId} required={onMatch === 'run' || Boolean(lookups.trim())}
                disabled={editing} onChange={event => setConversationId(event.target.value)}>
                <option value="">Choose a conversation</option>
                {conversationId && !conversations.some(item => item.id === conversationId) && (
                  <option value={conversationId}>Original conversation</option>
                )}
                {conversations.map(item => <option key={item.id} value={item.id}>{item.title || 'Untitled conversation'}</option>)}
              </Form.Select>
            </Form.Group>
            <details>
              <summary>Evaluation settings</summary>
              <div className="watcher-fields pt-3">
                {repeat === 'ongoing' && (
                  <Form.Group controlId="watcher-cooldown">
                    <Form.Label>Minimum seconds between notifications</Form.Label>
                    <Form.Control type="number" min={0} max={86400} step={1} value={cooldown}
                      onChange={event => setCooldown(Number(event.target.value))} />
                  </Form.Group>
                )}
                <Form.Group controlId="watcher-lookups">
                  <Form.Label>Additional lookup functions (optional)</Form.Label>
                  <Form.Control value={lookups} disabled={editing && !conversationId}
                    onChange={event => setLookups(event.target.value)} />
                  <Form.Text>Separate function names with commas.</Form.Text>
                </Form.Group>
                {onMatch === 'run' && (
                  <Form.Group controlId="watcher-actions">
                    <Form.Label>Functions for the follow-up Run (optional)</Form.Label>
                    <Form.Control value={actions} onChange={event => setActions(event.target.value)} />
                    <Form.Text>Separate function names with commas.</Form.Text>
                  </Form.Group>
                )}
                <Form.Group controlId="watcher-behavior">
                  <Form.Label>Match when</Form.Label>
                  <Form.Select value={behavior} onChange={event => {
                    const next = event.target.value as typeof behavior;
                    setBehavior(next);
                    setFirstCheck(watchAgain || next !== 'condition' ? 'baseline' : 'evaluate');
                  }}>
                    <option value="condition">The condition is true</option>
                    <option value="transition">The condition becomes true</option>
                    <option value="new_match">Something new matches</option>
                  </Form.Select>
                </Form.Group>
                <Form.Group controlId="watcher-first-check">
                  <Form.Label>First check</Form.Label>
                  <Form.Select value={firstCheck} disabled={watchAgain} onChange={event => setFirstCheck(event.target.value as typeof firstCheck)}>
                    <option value="evaluate">Evaluate immediately</option><option value="baseline">Save a quiet baseline</option>
                  </Form.Select>
                </Form.Group>
                <Form.Check id="watcher-comparison" label="Compare a returned field" checked={compare}
                  onChange={event => setCompare(event.target.checked)} />
                {compare && (
                  <>
                    <Form.Group controlId="watcher-field">
                      <Form.Label>Field path</Form.Label>
                      <Form.Control required value={field} onChange={event => setField(event.target.value)} />
                    </Form.Group>
                    <div className="watcher-field-pair">
                      <Form.Select aria-label="Comparison" value={operator}
                        onChange={event => setOperator(event.target.value as typeof operator)}>
                        <option value="below">Below</option><option value="above">Above</option><option value="equals">Equals</option>
                      </Form.Select>
                      <Form.Control aria-label="Target value" required value={threshold} onChange={event => setThreshold(event.target.value)} />
                    </div>
                    <Form.Group controlId="watcher-measurement-unit">
                      <Form.Label>Measurement unit (optional)</Form.Label>
                      <Form.Control value={measurementUnit} onChange={event => setMeasurementUnit(event.target.value)} />
                    </Form.Group>
                  </>
                )}
              </div>
            </details>
          </fieldset>
        </Form>
      </Modal.Body>
      <Modal.Footer>
        {error && <Alert role="alert" variant="danger" className="watcher-save-error">{error}</Alert>}
        <Button variant="outline-secondary" disabled={saving} onClick={onClose}>Cancel</Button>
        <Button type="submit" form="watcher-form" disabled={saving}>{editing ? 'Save changes' : 'Create watcher'}</Button>
      </Modal.Footer>
    </Modal>
  );
}

function functionNames(value: string): string[] {
  const names = [...new Set(value.split(',').map(part => part.trim()).filter(Boolean))];
  if (names.some(isPresentationName)) throw new Error('Interactive answers are only available in personal chats.');
  return names;
}
