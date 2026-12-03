import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type SubmitEvent, type MouseEvent, type RefObject } from 'react';
import { useDesktopSurface } from '../../../hooks/computers/input/useDesktopSurface';
import { useDesktopHover } from '../../../hooks/computers/input/useDesktopHover';
import { useWorkspacePerformance } from '../../../hooks/computers/useWorkspacePerformance';
import { useDesktopVideo } from '../../../hooks/computers/video/useDesktopVideo';
import { useWorkspaceDesktop, type WorkspaceDesktopClient } from '../../../hooks/computers/useWorkspaceDesktop';
import CloseRounded from '@mui/icons-material/CloseRounded';
import CloseFullscreenRounded from '@mui/icons-material/CloseFullscreenRounded';
import DesktopWindowsOutlined from '@mui/icons-material/DesktopWindowsOutlined';
import FullscreenRounded from '@mui/icons-material/FullscreenRounded';
import RefreshRounded from '@mui/icons-material/RefreshRounded';
import './WorkspaceDesktop.css';

const MAX_TEXT_LENGTH = 10_000;
const videoCaptions = {
  live: 'Live desktop',
  unavailable: 'Live view unavailable. Refresh for a screenshot.',
  reconnecting: 'Reconnecting to desktop…',
  connecting: 'Connecting to desktop…',
};
const desktopKeys = { Return: 'Enter', Tab: 'Tab', Escape: 'Escape', BackSpace: 'Backspace' };

export function WorkspaceDesktop({ workspaceId, client, expectedParentRunId, expectedGeneration, previewOnOpen, suspended = false, expanded = false, onExpandedChange, panelHeader }: Readonly<{
  workspaceId: string; client: WorkspaceDesktopClient; expectedParentRunId?: string; expectedGeneration?: number; previewOnOpen?: boolean;
  panelHeader?: { titleId: string; onClose: () => void; closeButton: RefObject<HTMLButtonElement | null> };
  suspended?: boolean; expanded?: boolean; onExpandedChange?: (expanded: boolean) => void;
}>) {
  const [snapshotOnly, setSnapshotOnly] = useState<{ client: WorkspaceDesktopClient; workspaceId: string }>();
  const videoUnsupported = snapshotOnly?.client === client && snapshotOnly.workspaceId === workspaceId;
  const useSnapshotPlayback = useCallback(() => setSnapshotOnly({ client, workspaceId }), [client, workspaceId]);
  const desktop = useWorkspaceDesktop(workspaceId, client, expectedParentRunId, previewOnOpen, expectedGeneration, videoUnsupported);
  const [performanceOpen, setPerformanceOpen] = useState(false);
  const activeView = desktop.verified && !suspended ? desktop.view : undefined;
  const control = desktop.authority?.control, controller = control?.controller;
  const mine = controller?.kind === 'human' && controller.currentView;
  const video = useDesktopVideo(client, workspaceId, activeView, performanceOpen, !!mine, videoUnsupported, useSnapshotPlayback);
  const performance = useWorkspacePerformance(client, workspaceId, activeView, video.visible, performanceOpen);
  const usage = performance?.usage;
  const showVideo = video.supported && desktop.verified;
  const snapshot = desktop.image && (!showVideo || video.paused || video.state === 'unavailable');
  const live = showVideo && !video.paused && video.visible && video.state === 'live';
  const pointerHelpId = useId();
  const [frameRatio, setFrameRatio] = useState<number>();
  const expandButton = useRef<HTMLButtonElement>(null);
  const expand = () => {
    if (!onExpandedChange) return;
    onExpandedChange(true);
    expandButton.current?.focus({ preventScroll: true });
    if (!video.supported && !desktop.image && desktop.verified && !desktop.busy) void desktop.refresh();
  };
  const [text, setText] = useState(''), [x, setX] = useState('0'), [y, setY] = useState('0');
  const [endX, setEndX] = useState('0'), [endY, setEndY] = useState('0');
  const point = { x: Number(x), y: Number(y) };
  const destination = { x: Number(endX), y: Number(endY) };
  const validPoint = x !== '' && y !== '' && [point.x, point.y].every(value => Number.isInteger(value) && value >= 0 && value <= 65_535);
  const validDestination = endX !== '' && endY !== '' && [destination.x, destination.y].every(value => Number.isInteger(value) && value >= 0 && value <= 65_535);
  const pending = !!control?.pendingInput || desktop.needsRecovery;
  const blocked = desktop.loading || desktop.busy;
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!desktop.busy) {
      setSlow(false);
      return;
    }
    const timer = setTimeout(() => setSlow(true), 800);
    return () => clearTimeout(timer);
  }, [desktop.busy]);
  const hover = useDesktopHover(live && !!desktop.canInput, workspaceId, control?.epoch, desktop.movePointer);
  const surface = useDesktopSurface(!!mine && !!activeView && !pending && (live || !!snapshot),
    [workspaceId, activeView?.generation, activeView?.viewId, control?.epoch].join('/'),
    desktop.sendDirect, surfacePoint, hover, performance?.interactiveDrag === true, desktop.updateDrag,
    performance?.orderedPointer === true, performance?.hoverGesture === true, desktop.offerAfterWheel);
  const click = (event: MouseEvent<HTMLButtonElement>) => {
    surface.cancelHover();
    surface.click(event, point);
  };
  const type = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (desktop.canInput && text && text.length <= MAX_TEXT_LENGTH) void desktop.send({ action: 'gui_type', payload: { text } });
  };

  function stageCaption() {
    if (showVideo) return video.paused || !video.visible ? 'Live view paused' : videoCaptions[video.state];
    if (mine) return 'Click the screen to send a pointer input.';
    if (desktop.watching) return 'Watching · updates about every 2 seconds';
    return desktop.image ? 'Updates paused · showing the last screenshot' : '';
  }

  function controlDescription() {
    if (mine) return 'You control this desktop.';
    if (controller?.kind === 'run') return 'The Run controls this desktop.';
    return controller ? 'Another authenticated view controls this desktop.' : 'Available to take over.';
  }

  const displayedRate = video.displayedFps === undefined ? 'Measuring displayed fps…' : video.displayedFps + ' fps displayed';
  const retryVideo = video.state === 'unavailable' && !video.paused;
  const videoAction = video.paused ? 'Resume live view' : 'Pause live view';
  return <section className={expanded ? 'workspace-desktop is-expanded' : 'workspace-desktop'} aria-label={`Desktop for workspace ${workspaceId}`} aria-busy={blocked}>
    <header className="desktop-toolbar">
      <div className="desktop-heading"><DesktopWindowsOutlined aria-hidden="true" />
        <div>{panelHeader ? <h2 id={suspended ? undefined : panelHeader.titleId}>Computer desktop</h2> : <h3>Workspace desktop</h3>}
          {desktop.authority && desktop.verified && <p>{controlDescription()}</p>}
        </div>
      </div>
      <div className="desktop-actions">
        <button type="button" aria-label="Refresh desktop" title="Refresh desktop" disabled={blocked}
          onClick={() => void desktop.refresh(video.paused || video.state === 'unavailable')}><RefreshRounded /></button>
        {onExpandedChange && <button type="button" ref={expandButton} aria-pressed={expanded} aria-label={expanded ? 'Exit expanded view' : 'Expand desktop'}
          title={expanded ? 'Exit expanded view' : 'Expand desktop'} onClick={expanded ? () => onExpandedChange(false) : expand}>
          {expanded ? <CloseFullscreenRounded /> : <FullscreenRounded />}
        </button>}
        {panelHeader && <button type="button" aria-label="Close Computer desktop" title="Close Computer desktop"
          onClick={panelHeader.onClose} ref={panelHeader.closeButton}><CloseRounded /></button>}
      </div>
    </header>
    <div className="desktop-actions">
      {video.supported && <select aria-label="Desktop frame rate" title="Desktop frame rate" value={video.frameRate}
        onChange={event => {
          const rate = Number(event.target.value);
          video.setFrameRate(rate === 30 || rate === 60 ? rate : 12);
        }}>
        <option value="12">12 fps</option><option value="30">30 fps</option>{performance?.supports60 && <option value="60">60 fps</option>}
      </select>}
      {video.supported ? <button type="button" disabled={!desktop.verified} onClick={() => retryVideo ? video.retry() : video.setPaused(!video.paused)}>
        {retryVideo ? 'Retry live view' : videoAction}</button> : <button type="button" disabled={!desktop.watching && (blocked || !desktop.verified || pending)}
          onClick={desktop.watching ? desktop.stopWatching : desktop.startWatching}>
        {desktop.watching ? 'Pause updates' : 'Resume updates'}
      </button>}
      {(!mine || !desktop.verified) && <button className="desktop-control" type="button"
        disabled={blocked || !desktop.verified || !desktop.authority || pending} onClick={() => void desktop.takeControl()}>Take control</button>}
      {mine && desktop.verified && <button className="desktop-control" type="button"
        disabled={blocked || pending} onClick={() => void desktop.returnControl()}>Return control to Run</button>}
    </div>
    <div className={mine ? 'desktop-console has-control' : 'desktop-console'}>
      <figure className="desktop-stage" style={{ '--desktop-frame-ratio': frameRatio } as CSSProperties}>
        {showVideo || desktop.image ? <button type="button" className={mine ? 'desktop-screen is-controlled' : 'desktop-screen'} ref={surface.screen} disabled={mine ? !activeView || pending : expanded || !onExpandedChange}
          onBlur={surface.clear} onKeyDown={surface.keyDown} onPaste={surface.paste} onContextMenu={surface.context}
          onPointerMove={event => {
            surface.move(event);
            if (surface.dragging() || !live || !desktop.canInput || event.pointerType === 'touch' || event.buttons || !video.canvas.current) return;
            const selected = desktopPoint(video.canvas.current, event.clientX, event.clientY);
            if (selected) surface.hover(selected);
          }}
          onPointerLeave={surface.leave} onPointerDown={surface.down} onPointerUp={surface.up} onPointerCancel={surface.clear}
          onClick={mine ? click : expand} aria-label={mine ? `Click desktop; keyboard activation uses X ${x}, Y ${y}` : 'Expand desktop preview'} aria-describedby={pointerHelpId}>
          {showVideo && <canvas ref={video.canvas} width={1280} height={800} aria-label="Workspace desktop live view"
            data-embedded-cursor={mine && live && video.embeddedCursor || undefined} hidden={!!snapshot} />}
          {snapshot && <img src={`data:image/png;base64,${desktop.image}`} alt="Latest workspace desktop screenshot" draggable={false}
            onLoad={({ currentTarget }) => {
              if (currentTarget.naturalHeight > 0) setFrameRatio(currentTarget.naturalWidth / currentTarget.naturalHeight);
            }} />}
        </button> : <button type="button" className="desktop-preview" disabled={blocked || !desktop.verified}
          onClick={() => void desktop.refresh()}><DesktopWindowsOutlined aria-hidden="true" />Show desktop preview</button>}
        <figcaption id={pointerHelpId} className="desktop-caption">{stageCaption()}</figcaption>
      </figure>
      <div className="desktop-feedback">
        {desktop.loading && <output>Verifying desktop access…</output>}
        {desktop.unavailable && <output>{desktop.unavailable}</output>}
        {surface.warning && <output>{surface.warning}</output>}
        {desktop.error && <p role="alert">{desktop.error}</p>}
        {desktop.notice && !desktop.error && <output>{desktop.notice}</output>}
        {pending && !desktop.error && <output>Input is paused until GAIA confirms the last action.</output>}
        {desktop.canRecoverPending && <p className="desktop-help">If your signed-in session changed, recover the workspace's stored pending result. This does not send your input again or take control.</p>}
        <div className="desktop-actions">
          {pending && <button type="button" disabled={blocked || !desktop.view} onClick={() => void desktop.recover()}>Recover original result</button>}
          {desktop.canRecoverPending && <button type="button" disabled={blocked} onClick={() => void desktop.recoverPending()}>Recover workspace pending result</button>}
          {desktop.busy && (slow || !video.supported) && <button type="button" onClick={desktop.stopWaiting}>Stop waiting</button>}
        </div>
      </div>
      <div className="desktop-panel">
        {desktop.view && <details className="desktop-input-options"><summary>Desktop input</summary>
          <fieldset className="desktop-input" aria-label="Desktop input" disabled={!desktop.canInput}>
            <form onSubmit={type}>
              <label>Text to type<textarea value={text} maxLength={MAX_TEXT_LENGTH} rows={1} onChange={event => setText(event.target.value)} /></label>
              <button type="submit" disabled={!text || text.length > MAX_TEXT_LENGTH}>Type text</button>
              {text.length > MAX_TEXT_LENGTH && <p role="alert">Text is too long. Use up to 10,000 characters; some symbols count as two.</p>}
            </form>
            <div className="desktop-actions">
              {Object.entries(desktopKeys).map(([key, label]) => <button key={key} type="button"
                onClick={() => void desktop.send({ action: 'gui_keypress', payload: { keys: [key] } })}>{label}</button>)}
              <button type="button" onClick={() => void desktop.send({ action: 'gui_keypress', payload: { keys: ['ctrl', 'l'] } })}>Address bar</button>
              <button type="button" onClick={() => void desktop.send({ action: 'gui_keypress', payload: { keys: ['ctrl', 'a'] } })}>Select all</button>
            </div>
            <details className="desktop-pointer-options"><summary>Pointer controls</summary>
              <div className="desktop-point">
                <label>Pointer X<input type="number" min={0} max={65_535} step={1} value={x} onChange={event => setX(event.target.value)} /></label>
                <label>Pointer Y<input type="number" min={0} max={65_535} step={1} value={y} onChange={event => setY(event.target.value)} /></label>
              </div>
              <div className="desktop-actions">
                <button type="button" disabled={!validPoint} onClick={() => void desktop.send({ action: 'gui_click', payload: { ...point, button: 1 } })}>Click point</button>
                <button type="button" disabled={!validPoint} onClick={() => void desktop.send({ action: 'gui_click', payload: { ...point, button: 3 } })}>Right click</button>
                <button type="button" disabled={!validPoint} onClick={() => void desktop.send({ action: 'gui_double_click', payload: point })}>Double click</button>
                <button type="button" disabled={!validPoint} onClick={() => void desktop.send({ action: 'gui_move', payload: point })}>Move pointer</button>
                <button type="button" disabled={!validPoint} onClick={() => void desktop.send({ action: 'gui_scroll', payload: { ...point, scroll_x: 0, scroll_y: -50 } })}>Scroll up</button>
                <button type="button" disabled={!validPoint} onClick={() => void desktop.send({ action: 'gui_scroll', payload: { ...point, scroll_x: 0, scroll_y: 50 } })}>Scroll down</button>
              </div>
              <details>
                <summary>Drag from the selected pointer coordinates</summary>
                <div className="desktop-point">
                  <label>Drag destination X<input type="number" min={0} max={65_535} step={1} value={endX} onChange={event => setEndX(event.target.value)} /></label>
                  <label>Drag destination Y<input type="number" min={0} max={65_535} step={1} value={endY} onChange={event => setEndY(event.target.value)} /></label>
                </div>
                <button type="button" disabled={!validPoint || !validDestination}
                  onClick={() => void desktop.send({ action: 'gui_drag', payload: { path: [point, destination] } })}>Drag to point</button>
              </details>
            </details>
          </fieldset>
        </details>}
        {activeView && client.performance && <details className="desktop-performance" open={performanceOpen}
          onToggle={event => setPerformanceOpen(event.currentTarget.open)}>
          <summary>Performance</summary>
          {performanceOpen && <dl>
            <dt>Live view</dt><dd>{video.frameRate} fps target · {live ? displayedRate : 'No current frame measurement'}</dd>
            <dt>Workspace CPU</dt><dd>{usage ? (usage.cpuMillis / 1000).toFixed(2) + ' of ' + usage.cpuLimitMillis / 1000 + ' vCPUs' : 'Awaiting guest sample'}</dd>
            <dt>Workspace memory</dt><dd>{usage ? Math.round(usage.memoryBytes / 2 ** 20) + ' of ' + Math.round(usage.memoryLimitBytes / 2 ** 20) + ' MiB' : 'Awaiting guest sample'}</dd>
          </dl>}
        </details>}
        <details className="desktop-help"><summary>About desktop control</summary>
          <p>{video.supported ? 'Live video starts when you open the desktop. Pause it at any time. Closing the panel or hiding the tab stops viewing. The Run can keep working.' : 'This browser uses screenshot updates for one minute at a time. Resume updates to watch again.'}</p>
          <p>Click the desktop to send keyboard input. Shift+Escape releases keyboard focus back to GAIA.</p>
          <p>Taking control gives you the mouse and keyboard. On profiles that track workspace activity, unresolved actions can block takeover, and new Run actions on this workspace are blocked while you have control. Work already running can continue.</p>
        </details>
      </div>
    </div>
  </section>;
}

function surfacePoint(element: HTMLElement, x: number, y: number, clamp = false) {
  const image = element.querySelector<HTMLImageElement | HTMLCanvasElement>('img,canvas:not([hidden])');
  return image && desktopPoint(image, x, y, clamp) || undefined;
}

function desktopPoint(image: HTMLCanvasElement | HTMLImageElement, clientX: number, clientY: number, clamp = false) {
  const width = image instanceof HTMLCanvasElement ? image.width : image.naturalWidth;
  const height = image instanceof HTMLCanvasElement ? image.height : image.naturalHeight;
  if (!width || !height) return;
  const box = image.getBoundingClientRect();
  if (box.width <= 0 || box.height <= 0) return;
  if (!clamp && (clientX < box.left || clientX >= box.right || clientY < box.top || clientY >= box.bottom)) return;
  clientX = Math.max(box.left, clientX);
  clientY = Math.max(box.top, clientY);

  return {
    x: Math.min(width - 1, Math.floor((clientX - box.left) * width / box.width)),
    y: Math.min(height - 1, Math.floor((clientY - box.top) * height / box.height)),
  };
}
