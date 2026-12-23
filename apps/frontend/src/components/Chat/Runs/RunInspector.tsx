import { useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { Button, Dialog, DialogActions, DialogContent, DialogTitle, IconButton } from '@mui/material';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import CloseIcon from '@mui/icons-material/Close';
import DownloadIcon from '@mui/icons-material/Download';
import RefreshIcon from '@mui/icons-material/Refresh';
import type { RunInspection } from '@gaia-framework/browser-sdk';
import { useServices } from '../../../hooks/useServices';
import { useTheme } from '../../../hooks/useTheme';
import { RunInspectionDetails } from './RunInspectionDetails';
import { downloadEvaluationSample } from './downloadEvaluationSample';
import '../MessageMoreActions.css';
import './RunInspector.css';

interface InspectorProps {
  readonly runId: string;
  readonly onBack?: () => void;
  readonly onClose: () => void;
}

interface InspectionState {
  runId: string;
  revision: number;
  data?: RunInspection;
  error?: string;
}

function useInspection(runId: string) {
  const { runChatService } = useServices();
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<InspectionState>();

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;

    runChatService.getRunInspection(runId, signal).then(data => {
      if (!signal.aborted) setResult({ runId, revision, data });
    }).catch((error: unknown) => {
      if (signal.aborted) return;

      const status = error && typeof error === 'object' && 'status' in error ? Number(error.status) : 0;
      const unavailable = [401, 403, 404, 501].includes(status);

      setResult(previous => {
        if (unavailable) {
          return { runId, revision, error: 'Inspection is unavailable for this run. Its records may have expired.' };
        }

        const data = previous?.runId === runId ? previous.data : undefined;
        const message = data ? 'Refresh failed. Showing the last saved view.' : 'Could not load run details.';

        return { runId, revision, data, error: message };
      });
    });

    return () => controller.abort();
  }, [runChatService, runId, revision]);

  const current = result?.runId === runId ? result : undefined;

  return {
    refresh: () => setRevision(value => value + 1),
    loading: current?.revision !== revision,
    data: current?.data,
    error: current?.error,
  };
}

// Restore disclosure and keyboard position after fetching a fresh parent snapshot.
function useTeamNavigation(runId: string, loaded: boolean) {
  const content = useRef<HTMLDivElement>(null);
  const history = useRef(new Map<string, { sections: Set<string>; link: string; top: number }>());

  function remember({ currentTarget: panel, target }: MouseEvent<HTMLDivElement>) {
    if (!(target instanceof Element)) return;
    const link = target.closest<HTMLElement>('[data-team-link]')?.dataset.teamLink;
    if (!link) return;

    const sections = new Set<string>();
    panel.querySelectorAll<HTMLDetailsElement>('[data-team-section][open]').forEach(element => {
      if (element.dataset.teamSection) sections.add(element.dataset.teamSection);
    });
    history.current.set(runId, { sections, link, top: panel.scrollTop });
  }

  useLayoutEffect(() => {
    const panel = content.current;
    const saved = history.current.get(runId);
    if (!loaded || !panel || !saved) return;

    history.current.delete(runId);
    panel.querySelectorAll<HTMLDetailsElement>('[data-team-section]').forEach(element => {
      element.open = saved.sections.has(element.dataset.teamSection ?? '');
    });
    panel.scrollTop = saved.top;
    const links = Array.from(panel.querySelectorAll<HTMLElement>('[data-team-link]'));
    links.find(element => element.dataset.teamLink === saved.link)?.focus({ preventScroll: true });
  }, [loaded, runId]);

  return { content, remember };
}

export function RunInspector({ runId, onClose, onBack }: InspectorProps) {
  const { theme } = useTheme();
  const id = useId();
  const title = useRef<HTMLHeadingElement>(null);
  const [path, setPath] = useState([runId]);
  const current = path.at(-1) ?? runId;
  const { data, error, loading, refresh } = useInspection(current);
  const { content, remember } = useTeamNavigation(current, !!data);
  const { runChatService } = useServices();
  const pending = useRef<AbortController | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportFailed, setExportFailed] = useState(false);

  useEffect(() => {
    setExporting(false);
    setExportFailed(false);
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [current, data, loading, runChatService]);

  const child = path.length > 1;

  useEffect(() => {
    title.current?.focus();
  }, [current]);

  function navigate(next: string[]) {
    setPath(next);
    setExportFailed(false);
  }

  async function exportSample() {
    if (!data || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setExportFailed(false);
    setExporting(true);
    try {
      const sample = await runChatService.getRunEvaluationSample(current, controller.signal);
      if (!controller.signal.aborted) downloadEvaluationSample(sample);
    } catch {
      if (!controller.signal.aborted) setExportFailed(true);
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setExporting(false);
      }
    }
  }

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="sm" aria-labelledby={id}
      slotProps={{ paper: { className: `message-source-surface run-inspector ${theme}` } }}>
      <div className="run-inspector__header">
        {!child && onBack && (
          <IconButton aria-label="Back to conversation" title="Back to conversation" onClick={onBack}>
            <ArrowBackIcon fontSize="small" />
          </IconButton>
        )}
        {child && (
          <IconButton aria-label="Back to parent run" title="Back to parent run" onClick={() => navigate(path.slice(0, -1))}>
            <ArrowBackIcon fontSize="small" />
          </IconButton>
        )}
        <DialogTitle id={id} ref={title} tabIndex={-1}>{child ? 'Subagent run' : 'Run inspector'}</DialogTitle>
        <IconButton aria-label="Refresh run details" title="Refresh run details" disabled={loading} onClick={refresh}>
          <RefreshIcon className={loading ? 'run-inspector__refreshing' : undefined} fontSize="small" />
        </IconButton>
        <IconButton aria-label="Close inspector" title="Close" onClick={onClose}>
          <CloseIcon fontSize="small" />
        </IconButton>
      </div>
      <DialogContent key={current} ref={content} onClickCapture={remember} dividers aria-busy={loading}>
        {error && (
          <p className="run-inspector__error" role="alert">
            {error} <Button disabled={loading} onClick={refresh}>Retry</Button>
          </p>
        )}
        {loading && <p className={data ? 'run-inspector__sr' : undefined} role="status">Loading run details…</p>}
        {data && <RunInspectionDetails data={data} inspectChild={id => navigate([...path, id])} />}
      </DialogContent>
      {exportFailed && <div className="run-inspector__error" role="alert">Could not export this sample.</div>}
      <DialogActions disableSpacing>
        <Button startIcon={<DownloadIcon />} disabled={!data || loading || !!error || exporting} onClick={exportSample}
          title="Download a JSON sample without prompts, tool arguments or identifiers">
          {exporting ? 'Exporting…' : 'Export evaluation sample'}
        </Button>
        <Button variant="contained" disableElevation onClick={onClose}>Done</Button>
      </DialogActions>
    </Dialog>
  );
}
