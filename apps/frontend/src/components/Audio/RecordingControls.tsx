import React from 'react';
import { Button, ProgressBar } from 'react-bootstrap';

interface RecordingControlsProps {
  isStarting?: boolean;
  isRecording: boolean;
  isPaused: boolean;
  recordingDuration: number;
  audioURL: string | null;
  startRecording: () => void;
  pauseRecording: () => void;
  resumeRecording: () => void;
  stopRecording: () => void;
  formatDuration: (duration: number) => string;
}

const RecordingControls: React.FC<RecordingControlsProps> = ({
  isStarting = false,
  isRecording,
  isPaused,
  recordingDuration,
  audioURL,
  startRecording,
  pauseRecording,
  resumeRecording,
  stopRecording,
  formatDuration,
}) => {
  return (
    <div className="mb-3">
      <div className="d-flex align-items-center mb-3">
        {isRecording ? (
          isPaused ? (
            <Button variant="primary" onClick={resumeRecording} style={{ marginRight: '10px' }}>
              Resume Recording
            </Button>
          ) : (
            <Button variant="warning" onClick={pauseRecording} style={{ marginRight: '10px' }}>
              Pause Recording
            </Button>
          )
        ) : (
          <Button
            variant="primary"
            onClick={startRecording}
            disabled={isStarting}
            style={{ marginRight: '10px' }}
          >
            {isStarting ? 'Waiting for microphone…' : 'Start Recording'}
          </Button>
        )}
        {isRecording && (
          <Button variant="danger" onClick={stopRecording} style={{ marginLeft: '10px' }}>
            Stop Recording
          </Button>
        )}
      </div>
      {isRecording && <ProgressBar animated now={100} label="Recording..." />}
      {recordingDuration > 0 && <div className="mt-2">Duration: {formatDuration(recordingDuration)}</div>}
      {audioURL && (
        <div className="mt-3">
          <audio controls src={audioURL} className="w-100" />
          <p className="mt-2 text-success">Audio recorded successfully!</p>
        </div>
      )}
    </div>
  );
};

export default RecordingControls;
