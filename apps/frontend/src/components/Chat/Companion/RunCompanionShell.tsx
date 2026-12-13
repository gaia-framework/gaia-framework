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
import { ReviewCompanionRun, RunDock } from './RunDock';
import { RunPanel } from './RunPanel';

export function RunCompanionShell({ children }: { children: ReactNode }) {
  const userId = useContext(AuthContext)?.currentUser?.id;
  const settings = useContext(SettingsContext)?.settings;
  const pending = useContext(RunActivityContext)?.pendingRuns;
  const service = useContext(ServicesContext)?.runChatService;
  const voice = useVoiceCallDock();
  const route = useMatch('/conversations/:conversationId')?.params.conversationId;
  const preferences = companionPreferences(settings, userId);
  const { text, background } = preferences;
  const enabled = !!userId && preferences.enabled !== false && (text !== 'off' || background !== 'off');
  const { hash, state } = useLocation();
  const blocked = !!voice?.active || !!voice?.showing || !!getSettingsTabFromHash(hash);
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
      const allow = !blocked && !document.hidden && text === 'expressive' && !preferences.still;
      const now = Date.now();
      setRecords(previous => recordProgress(previous, event, now, allow));
    });
  }, [enabled, service, text, blocked, preferences.still]);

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
    setRecords(previous => reconcileWork(previous, pending, now));
  }, [enabled, pending]);

  useEffect(() => {
    if (text !== 'expressive' || preferences.still) {
      director.stop(true);
      setRecords(previous => {
        if (![...previous.values()].some(item => item.expressive)) return previous;
        return new Map([...previous].map(([id, item]) => [id, { ...item, expressive: false }]));
      });
    }
  }, [text, preferences.still, director]);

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
  const work = chat ?? items[index];
  const visibleId = work?.runId;
  useLayoutEffect(() => {
    if (!visibleId) return;
    setRecords(previous => {
      const record = previous.get(visibleId);
      if (!record || record.shown) return previous;
      return new Map(previous).set(visibleId, { ...record, shown: true });
    });
  }, [visibleId]);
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
  const dismiss = () => {
    if (work) setRecords(previous => new Map(previous).set(work.runId, { ...work, dismissed: true }));
    setSelected(undefined);
  };

  return <RunDock.Provider value={dock}>
    {work && service && createPortal(<RunPanel work={work} preferences={preferences} director={director} service={service}
      inline={!!chat} relaxed={relaxed} status={!chat || settings?.showRunStatusAndDuration !== false}
      count={items.length} dismiss={dismiss} docked={docked} dock={() => setDocked(value => !value)}
      next={items.length > 1 ? () => setSelected(items[(index + 1) % items.length].runId) : undefined}
    />, host)}
    {work && !chat && <div ref={mount} className="run-companion-dock" />}
    <ReviewCompanionRun.Provider value={enabled ? state?.reviewCompanionRun : undefined}>
      {children}
    </ReviewCompanionRun.Provider>
  </RunDock.Provider>;
}
