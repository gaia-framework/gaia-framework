import { useEffect, useRef, useState, type FormEventHandler, type ReactNode } from 'react';
import TuneOutlined from '@mui/icons-material/TuneOutlined';
import NotificationsOutlined from '@mui/icons-material/NotificationsOutlined';
import LinkOutlined from '@mui/icons-material/LinkOutlined';
import CategoryOutlined from '@mui/icons-material/CategoryOutlined';
import AutoAwesomeOutlined from '@mui/icons-material/AutoAwesomeOutlined';
import ScheduleOutlined from '@mui/icons-material/ScheduleOutlined';
import LowPriorityOutlined from '@mui/icons-material/LowPriorityOutlined';
import NotificationsActiveOutlined from '@mui/icons-material/NotificationsActiveOutlined';
import ReplayOutlined from '@mui/icons-material/ReplayOutlined';
import AdminPanelSettingsOutlined from '@mui/icons-material/AdminPanelSettingsOutlined';
import { focusSection } from './setup';
import './SettingsLayout.css';

const basic = [
  ['general', 'General', TuneOutlined],
  ['sources', 'Sources', LinkOutlined],
  ['topics', 'Topics', CategoryOutlined],
  ['channels', 'Alert channels', NotificationsOutlined],
  ['personalization', 'Personalization', AutoAwesomeOutlined],
  ['schedule', 'Schedule & limits', ScheduleOutlined],
] as const;
const sections = [
  ...basic,
  ['priorities', 'Priorities', LowPriorityOutlined],
  ['important', 'Important alerts', NotificationsActiveOutlined],
  ['escalation', 'Escalation', ReplayOutlined],
  ['permissions', 'Learning & actions', AdminPanelSettingsOutlined],
] as const;

type Props = {
  saving: boolean;
  enabled: boolean;
  reliability: boolean;
  children: ReactNode;
  onSubmit: FormEventHandler<HTMLFormElement>;
};

export default function SettingsLayout({
  enabled,
  reliability,
  children,
  onSubmit,
  saving,
}: Readonly<Props>) {
  const [current, setCurrent] = useState<string>('general');
  const form = useRef<HTMLFormElement>(null);
  const nav = useRef<HTMLElement>(null);
  const items = reliability ? sections : basic;

  useEffect(() => {
    const content = form.current;
    const scroller = content?.closest('.insights-page');
    const menu = nav.current;
    if (!content || !scroller || !menu) return;
    const panels = Array.from(content.querySelectorAll<HTMLElement>('[data-section]'));
    const track = () => {
      const top = scroller.getBoundingClientRect().top;
      const compact = menu.querySelector('select')?.offsetHeight;
      const visibleTop = top + (compact ? menu.offsetHeight : 0);
      const bottom = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2;
      const focused =
        bottom &&
        panels.find((el) => el === document.activeElement && el.getBoundingClientRect().top >= visibleTop);
      const panel =
        focused ||
        (bottom ? panels.at(-1) : panels.findLast((el) => el.getBoundingClientRect().top <= visibleTop + 36));
      setCurrent(panel?.dataset.section ?? 'general');
    };
    track();
    scroller.addEventListener('scroll', track, { passive: true });
    window.addEventListener('resize', track);
    return () => {
      scroller.removeEventListener('scroll', track);
      window.removeEventListener('resize', track);
    };
  }, [enabled, items]);

  useEffect(() => {
    const section = new URLSearchParams(window.location.search).get('section');
    if (enabled && section && items.some(([id]) => id === section)) goTo(section);
  }, [enabled, items]);

  function goTo(section: string) {
    if (focusSection(form.current, section)) setCurrent(section);
  }

  return (
    <div className="insight-settings-layout">
      {enabled && (
        <nav className="insight-settings-nav" aria-label="Settings sections" ref={nav}>
          <label>
            <span>Jump to</span>
            <select
              aria-label="Go to settings section"
              value={current}
              onChange={(event) => goTo(event.target.value)}
            >
              {items.map(([id, title]) => (
                <option key={id} value={id}>
                  {title}
                </option>
              ))}
            </select>
          </label>
          <div>
            {items.map(([id, title, Icon]) => (
              <button
                type="button"
                key={id}
                onClick={() => goTo(id)}
                aria-current={id === current ? 'location' : undefined}
              >
                <Icon fontSize="small" aria-hidden />
                {title}
              </button>
            ))}
          </div>
        </nav>
      )}
      <form
        className="insight-settings"
        aria-busy={saving}
        inert={saving}
        ref={form}
        onSubmit={onSubmit}
        onFocus={(event) => {
          const section = event.target.closest<HTMLElement>('[data-section]')?.dataset.section;
          if (section) setCurrent(section);
        }}
      >
        {children}
      </form>
    </div>
  );
}
