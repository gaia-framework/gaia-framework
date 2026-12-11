import { useState } from 'react';
import type { MediaDto } from '@gaia-framework/browser-sdk';

export default function VideoDetails({ clip, size }: { clip: MediaDto; size: string }) {
  const [dimensions, setDimensions] = useState(clip.resolution);
  const [seconds, setSeconds] = useState(clip.duration);
  const [copyStatus, setCopyStatus] = useState('');
  const [playbackFailed, setPlaybackFailed] = useState(false);
  const prompt = clip.prompt;

  async function copy(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopyStatus(label + ' copied.');
    } catch {
      setCopyStatus('Select the text and copy it manually.');
    }
  }

  return (
    <div className="library-video-layout">
      <div className="library-video-stage">
        <video aria-label="Saved video playback" controls playsInline src={clip.signedUrl}
          onError={() => setPlaybackFailed(true)}
          onLoadedMetadata={({ currentTarget }) => {
            if (currentTarget.videoWidth && currentTarget.videoHeight) {
              setDimensions({ width: currentTarget.videoWidth, height: currentTarget.videoHeight });
            }
            if (Number.isFinite(currentTarget.duration)) setSeconds(currentTarget.duration);
          }} />
        {playbackFailed && <p role="alert">Video playback is unavailable.</p>}
      </div>
      <div className="library-video-info">
        <dl className="library-video-facts">
          {clip.generationModel && <div><dt>Model</dt><dd>{clip.generationModel}</dd></div>}
          {seconds != null && <div><dt>Duration</dt><dd>{Number(seconds.toFixed(1))} s</dd></div>}
          {dimensions && <div><dt>Resolution</dt><dd>{dimensions.width} × {dimensions.height}</dd></div>}
          <div><dt>Type</dt><dd>{clip.mimeType}</dd></div>
          <div><dt>Size</dt><dd>{size}</dd></div>
          <div><dt>Created</dt><dd>{new Date(clip.createdAt).toLocaleString()}</dd></div>
        </dl>
        {prompt && <section className="library-video-prompt">
          <div><h3>Prompt</h3><button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => copy(prompt, 'Prompt')}>Copy prompt</button></div>
          <p>{prompt}</p>
        </section>}
        {clip.fileName && <dl className="library-video-filename"><dt>Filename</dt><dd>{clip.fileName}
          <button type="button" className="btn btn-link btn-sm" onClick={() => copy(clip.fileName!, 'Filename')}>Copy filename</button>
        </dd></dl>}
        <span role="status">{copyStatus}</span>
      </div>
    </div>
  );
}
