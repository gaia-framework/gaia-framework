import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { FiCornerDownLeft, FiSend, FiRefreshCw } from 'react-icons/fi';
import { delta, keys, point, printable, fitViewport, type Viewport, type BrowserInput } from './session';

interface ViewportProps {
  shared?: 'browser' | 'desktop';
  paused?: boolean;
  image?: string;
  viewport: Viewport;
  onSize: (size: Viewport) => void;
  loading?: string;
  error?: string;
  retry: () => void;
  actualSize: boolean;
  running: boolean;
  enhanced: boolean;
  interact: (input: BrowserInput) => boolean;
  click: (x: number, y: number) => void;
}

type InputState = Pick<ViewportProps, 'shared' | 'error' | 'running' | 'loading' | 'enhanced'>;

function inputHelp({ shared, error, running, loading, enhanced }: InputState) {
  if (error) {
    return shared === 'desktop'
      ? 'Input paused. Stop desktop control to return it to the original run.'
      : 'Input paused. You can also stop the app without refreshing the page.';
  }

  if (!running && !loading) {
    if (shared === 'desktop') return 'Desktop input is paused.';
    return shared ? 'Page input is paused.' : 'Page input is available when the app is running.';
  }

  if (shared === 'desktop') {
    return 'Select the desktop to type or scroll. To press Tab inside the desktop, use Send key.';
  }

  return enhanced
    ? 'Select the page to type or scroll. Tab leaves the page. Use test data only.'
    : 'Click the page to interact. Update the host and Chromium image for typing, scrolling and navigation.';
}

export function BrowserViewport({
  shared,
  paused,
  image,
  viewport,
  onSize,
  loading,
  error,
  retry,
  actualSize,
  running,
  enhanced,
  interact,
  click,
}: Readonly<ViewportProps>) {
  const frame = useRef<HTMLDivElement>(null);
  const target = useRef<HTMLInputElement>(null);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const swiped = useRef(false);
  const [text, setText] = useState('');
  const [key, setKey] = useState<(typeof keys)[number]>('Tab');
  const help = useId();
  // A pending click temporarily pauses input. Keep focus until the next frame
  // so the user can type without clicking the remote field a second time.
  const canType = running && enhanced && !paused;
  const hasImage = !!image;
  const sharedLabel = shared === 'desktop' ? 'Private desktop' : 'Shared browser page';

  useLayoutEffect(() => {
    const node = frame.current;
    if (!node) return;
    // The image never determines this box. The layout subtracts the actual
    // toolbar, keyboard and status heights first, including wrapped controls.
    function measure() {
      if (node?.clientWidth && node.clientHeight) onSize(fitViewport(node.clientWidth, node.clientHeight));
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [onSize]);

  // Take wheel input only while the image owns focus. Scrolling elsewhere always
  // moves the host pane, including the oversize page in 100% mode.
  useEffect(() => {
    const node = target.current;
    if (!node || !canType) return;
    function wheel(e: WheelEvent) {
      if (!node || node !== document.activeElement || e.ctrlKey || e.metaKey) return;
      const location = point(node.getBoundingClientRect(), e.clientX, e.clientY, viewport);
      if (!location) return;
      const wheelUnit = () => {
        if (e.deltaMode === 1) return 16;
        if (e.deltaMode === 2) return viewport.height;
        return 1;
      };

      const unit = wheelUnit();
      const deltaX = delta(e.deltaX * unit);
      const deltaY = delta(e.deltaY * unit);
      if ((deltaX || deltaY) && interact({ operation: 'scroll', ...location, deltaX, deltaY })) {
        e.preventDefault();
      }
    }
    node.addEventListener('wheel', wheel, { passive: false });
    return () => node.removeEventListener('wheel', wheel);
  }, [canType, hasImage, interact, viewport]);

  const viewportContent = () => {
    if (error) {
      return (
        <div className="guest-loading">
          <p role="alert">{error}</p>
          <button type="button" onClick={retry} className="primary">
            <FiRefreshCw /> Refresh view
          </button>
        </div>
      );
    }
    if (image) {
      return (
        <input
          type="image"
          disabled={!running}
          aria-disabled={paused || !running}
          tabIndex={canType ? 0 : -1}
          ref={target}
          alt={shared ? sharedLabel : 'Running app in isolated Chromium'}
          aria-describedby={help}
          draggable={false}
          src={'data:image/jpeg;base64,' + image}
          style={{
            touchAction: canType && !actualSize ? 'pinch-zoom' : 'auto',
            width: actualSize
              ? viewport.width
              : 'min(100%, ' + (100 * viewport.width) / viewport.height + 'cqh)',
            aspectRatio: viewport.width + ' / ' + viewport.height,
          }}
          onPointerDown={(event) => {
            swiped.current = false;
            touch.current =
              canType && !actualSize && event.pointerType === 'touch' && event.isPrimary
                ? { x: event.clientX, y: event.clientY }
                : null;
          }}
          onPointerCancel={() => {
            touch.current = null;
          }}
          onPointerUp={(event) => {
            const start = touch.current;
            touch.current = null;
            if (!start || !canType || actualSize) return;
            const dx = start.x - event.clientX;
            const dy = start.y - event.clientY;
            if (Math.hypot(dx, dy) < 10) return;
            swiped.current = true;
            const rect = event.currentTarget.getBoundingClientRect();
            const location = point(rect, start.x, start.y, viewport);
            if (!location) return;
            interact({
              operation: 'scroll',
              ...location,
              deltaX: delta((dx * viewport.width) / rect.width),
              deltaY: delta((dy * viewport.height) / rect.height),
            });
          }}
          onClick={(event) => {
            event.preventDefault();
            if (!running || paused || !event.detail || swiped.current) return;
            const node = event.currentTarget;
            const location = point(node.getBoundingClientRect(), event.clientX, event.clientY, viewport);
            if (!location) return;
            if (canType) node.focus({ preventScroll: true });
            click(location.x, location.y);
          }}
          onKeyDown={(event) => {
            if (!canType || event.ctrlKey || event.altKey || event.metaKey || event.nativeEvent.isComposing)
              return;
            // Preserve keyboard navigation out of the image. The guest's Tab
            // and Shift+Tab are available explicitly in the key picker.
            if (event.key === 'Tab') return;
            const key = keys.find((k) => k === (event.key === ' ' ? 'Space' : event.key));
            if (key) interact({ operation: 'key', key });
            else if ([...event.key].length === 1 && printable(event.key)) {
              interact({ operation: 'text', text: event.key });
            } else return;
            event.preventDefault();
            event.stopPropagation();
          }}
        />
      );
    }
    if (!loading) return null;
    return (
      <output className="guest-loading">
        <span>{loading}</span>
        <progress aria-label="Preparing browser session" />
      </output>
    );
  };

  return (
    <>
      <div className="guest-frame" ref={frame} data-actual={actualSize}>
        {viewportContent()}
      </div>
      {/* Reserve the exact hint height before measuring the first frame. */}
      <small id={help} style={{ visibility: !running && loading ? 'hidden' : 'visible' }}>
        {inputHelp({ shared, error, running, loading, enhanced })}
      </small>
      {enhanced && (
        <form
          className="guest-input"
          autoComplete="off"
          onSubmit={(event) => {
            event.preventDefault();
            if (canType && printable(text) && interact({ operation: 'text', text })) setText('');
          }}
        >
          <div>
            <input
              aria-label="Text for the focused app field"
              placeholder="Type into the selected field"
              value={text}
              onChange={(e) => setText(e.target.value)}
              disabled={!canType}
              autoCapitalize="off"
              spellCheck={false}
              maxLength={1024}
            />
            <button
              type="submit"
              disabled={!canType || !printable(text)}
              aria-label="Send text"
              title="Send text"
            >
              <FiSend />
            </button>
          </div>
          <div>
            <button
              type="button"
              disabled={!canType}
              onClick={() => interact({ operation: 'key', key: 'Enter' })}
            >
              <FiCornerDownLeft /> Enter
            </button>
            <select
              aria-label="Key to send"
              disabled={!canType}
              value={key}
              onChange={(e) => setKey(keys.find((k) => k === e.target.value) ?? 'Tab')}
            >
              {keys.map((k) => (
                <option value={k} key={k}>
                  {k}
                </option>
              ))}
            </select>
            <button type="button" disabled={!canType} onClick={() => interact({ operation: 'key', key })}>
              Send key
            </button>
          </div>
        </form>
      )}
    </>
  );
}
