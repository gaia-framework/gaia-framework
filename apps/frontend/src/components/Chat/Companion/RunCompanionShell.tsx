import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useMatch } from 'react-router-dom';
import { AuthContext } from '../../../contexts/AuthContext';
import { RunActivityContext } from '../../../contexts/RunActivityContext';
import { ServicesContext } from '../../../contexts/ServicesContext';
import { SettingsContext } from '../../../contexts/SettingsContext';
import { companionPreferences } from '../../../utils/companionPreferences';
import { getSettingsTabFromHash } from '../../Modals/Settings/settingsRoute';
import { useVoiceCallDock } from '../Voice/VoiceCallShell';
import { reconcileWork, recordProgress, visibleWork, type Work } from './activity';
import { RunDirection } from './RunDirection';
import { ReviewCompanionRun, RunConsent, RunDock } from './RunDock';
import { RunPanel } from './RunPanel';

export function RunCompanionShell({ children }: Readonly<{ children: ReactNode }>) {
  const userId = useContext(AuthContext)?.currentUser?.id;
  const settings = useContext(SettingsContext)?.settings;
  const pending = useContext(RunActivityContext)?.pendingRuns;
  const service = useContext(ServicesContext)?.runChatService;
  const voice = useVoiceCallDock();
  const route = useMatch('/conversations/:conversationId')?.params.conversationId;
  const preferences = companionPreferences(settings, userId);
  const { text, background } = preferences;
  const enabled = !!userId && preferences.enabled !== false && (text !== 'off' || background !== 'off');
  const consent = useMemo(() => enabled && userId && text === 'expressive' && !preferences.still
    ? { owner: userId, personalize: !!preferences.personalize } : undefined,
  [enabled, userId, text, preferences.still, preferences.personalize]);
  const { hash, state } = useLocation();
  // An idle inline header keeps replay controls but owns no animation slot.
  const blocked = voice?.active || (voice?.showing && !voice.idleHeader) || !!getSettingsTabFromHash(hash);
  const [hidden, setHidden] = useState(document.hidden);
  const [records, setRecords] = useState(() => new Map<string, Work>());
  const [director] = useState(() => new RunDirection());
  const [host] = useState(() => document.createElement('div'));
  const [docked, setDocked] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [, refresh] = useState(0);

  // No text ever enters this component. Only new turns, observed while the
  // user has opted in, can ask the server to interpret a trigger message.
  useLayoutEffect(() => {
    if (!enabled || !service) return;
    return service.observeProgress(event => {
      // Re-enabling identical settings cannot revive a queued or uploading message.
      const allow = event.state === 'started' && !!consent && event.companion === consent
        && !blocked && !document.hidden;
      const now = Date.now();
      setRecords(previous => recordProgress(previous, event, now, allow));
    });
  }, [enabled, service, consent, blocked]);

  useEffect(() => {
    if (!enabled) return;
    const change = () => setHidden(document.hidden);
    change();
    document.addEventListener('visibilitychange', change);
    return () => document.removeEventListener('visibilitychange', change);
  }, [enabled]);

  useLayoutEffect(() => {
    director.stop(true);
    setRecords(previous => previous.size ? new Map() : previous);
    setSelected(undefined);
  }, [userId, service, enabled, director]);

  useLayoutEffect(() => {
    if (!enabled || !pending) return;
    const now = Date.now();
    setRecords(previous => reconcileWork(previous, pending, now, id => service?.pausedStatus?.(id)));
  }, [enabled, pending, service]);

  useLayoutEffect(() => {
    // Consent changes apply to future turns. Cancel any queued/active decision
    // and never apply an expanded scope to a previously submitted message.
    director.stop(true);
    setRecords(previous => {
      if (![...previous.values()].some(item => item.expressive)) return previous;
      return new Map([...previous].map(([id, item]) => [id, { ...item, expressive: false }]));
    });
  }, [text, preferences.still, preferences.personalize, director]);

  const now = Date.now();
  const { chat, items, nextAt } = enabled && !hidden && !blocked && pending
    ? visibleWork(records, pending, preferences, route, now)
    : { chat: undefined, items: [], nextAt: Infinity };
  useEffect(() => {
    if (!Number.isFinite(nextAt)) return;
    const timer = window.setTimeout(() => refresh(tick => tick + 1), Math.max(1, nextAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [nextAt]);

  const index = Math.max(0, items.findIndex(item => item.runId === selected));
  const backgroundWork = items[index];
  const work = chat ?? backgroundWork;
  const chatId = chat?.runId;
  const backgroundId = backgroundWork?.runId;
  useLayoutEffect(() => {
    if (!chatId && !backgroundId) return;
    const shownAt = Date.now();
    setRecords(previous => {
      let next = previous;
      for (const id of [chatId, backgroundId]) {
        if (!id) continue;
        const record = previous.get(id);
        if (!record || (record.shown && (record.ended === undefined || record.notifiedAt !== undefined))) continue;
        if (next === previous) next = new Map(previous);
        next.set(id, { ...record, shown: true, notifiedAt: record.ended === undefined ? undefined : shownAt });
      }
      return next;
    });
  }, [chatId, backgroundId, chat?.ended, backgroundWork?.ended]);
  const mount = useCallback((slot: HTMLDivElement | null) => {
    if (slot) slot.appendChild(host);
  }, [host]);
  const runId = chat?.runId;
  const conversationId = chat?.conversationId;
  const closing = chat?.closing;
  const dock = useMemo(() => runId && conversationId ? { runId, conversationId, mount, closing } : null,
    [runId, conversationId, mount, closing]);
  const relaxed = useCallback((id: string) => {
    const relaxedAt = Date.now();
    setRecords(previous => {
      const record = previous.get(id);
      if (record?.phase !== 'completed' || record.relaxedAt !== undefined) return previous;
      return new Map(previous).set(id, { ...record, relaxedAt });
    });
  }, [setRecords]);
  const dismiss = (id: string) => {
    setRecords(previous => {
      const record = previous.get(id);
      return record ? new Map(previous).set(id, { ...record, dismissed: true }) : previous;
    });
    if (id === backgroundId) setSelected(undefined);
  };
  const panel = {
    preferences, director, relaxed, docked, count: items.length, dock: () => setDocked(value => !value),
    next: items.length > 1 ? () => setSelected(items[(index + 1) % items.length].runId) : undefined,
  };

  return <RunDock.Provider value={dock}>
    {work && service && createPortal(<RunPanel {...panel} work={work} service={service}
      inline={!!chat} status={!chat || settings?.showRunStatusAndDuration !== false} dismiss={() => dismiss(work.runId)}
    />, host)}
    {backgroundWork && service && (chat
      ? <div key="compact" className="run-companion-dock">
          <RunPanel {...panel} work={backgroundWork} service={service} compact inline={false}
            status dismiss={() => dismiss(backgroundWork.runId)} />
        </div>
      : <div ref={mount} className="run-companion-dock" />)}
    <ReviewCompanionRun.Provider value={enabled ? state?.reviewCompanionRun : undefined}>
      <RunConsent.Provider value={consent}>{children}</RunConsent.Provider>
    </ReviewCompanionRun.Provider>
  </RunDock.Provider>;
}
