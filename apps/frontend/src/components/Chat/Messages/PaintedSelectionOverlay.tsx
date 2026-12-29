import { selectionColor } from '../InputArea/imageMaskDrawing';
import './PaintedSelectionOverlay.css';

/** The stored PNG uses white for selected pixels and black for preserved pixels. */
export default function PaintedSelectionOverlay({ maskUrl }: Readonly<{ maskUrl: string }>) {
  return <span aria-hidden="true" className="painted-selection-overlay"
    style={{ maskImage: `url(${JSON.stringify(maskUrl)})`, backgroundColor: selectionColor }} />;
}
