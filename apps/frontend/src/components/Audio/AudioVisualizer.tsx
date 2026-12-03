import React from 'react';
import './AudioVisualizer.css';
import useAudioVisualizer from '../../hooks/audio/useAudioVisualizer';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import PauseIcon from '@mui/icons-material/Pause';
import { useTheme } from '../../hooks/useTheme';

interface AudioVisualizerProps {
  audioUrl: string;
  onAudioEnd: () => void;
}

const formatTime = (time: number) => {
  const minutes = Math.floor(time / 60);
  const seconds = Math.floor(time % 60);
  return `${minutes}:${seconds < 10 ? '0' : ''}${seconds}`;
};

const AudioVisualizer: React.FC<AudioVisualizerProps> = ({ audioUrl, onAudioEnd }) => {
  const {
    canvasRef,
    audioRef,
    isPlaying,
    currentTime,
    duration,
    togglePlayPause,
    seek,
  } = useAudioVisualizer(audioUrl, onAudioEnd);

  const {theme} = useTheme();
  const iconColor = theme === 'dark' ? '#ffffff' : '#000000';

  const handleSeek = (event: React.ChangeEvent<HTMLInputElement>) => {
    seek(Number(event.target.value));
  };

  return (
    <div className="visualizer-container">
      <canvas ref={canvasRef} className="visualizer-canvas" />
      <audio ref={audioRef} />

      <div className="controls">
        <button onClick={togglePlayPause} className="play-pause-button">
          {isPlaying ? <PauseIcon style={{ color: iconColor }} /> : <PlayArrowIcon style={{ color: iconColor }} />}
        </button>
        <div className="time">
          {formatTime(currentTime)} / {formatTime(duration)}
        </div>
        <input
          type="range"
          min="0"
          max={duration}
          value={currentTime}
          onChange={handleSeek}
        />
      </div>
    </div>
  );
};

export default AudioVisualizer;