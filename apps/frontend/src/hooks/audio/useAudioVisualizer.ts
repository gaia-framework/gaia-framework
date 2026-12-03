import { useRef, useEffect, useState, useCallback } from 'react';
import logger from '../../utils/logger';

const useAudioVisualizer = (audioUrl: string, onAudioEnd: () => void) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const animationRef = useRef<number | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);

  const initAudio = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;

    audioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)();
    analyserRef.current = audioContextRef.current.createAnalyser();
    const source = audioContextRef.current.createMediaElementSource(audio);
    source.connect(analyserRef.current);
    analyserRef.current.connect(audioContextRef.current.destination);
    analyserRef.current.fftSize = 256;
  }, []);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const analyser = analyserRef.current;
    if (!canvas || !analyser) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const bufferLength = analyser.frequencyBinCount;
    const dataArray = new Uint8Array(bufferLength);

    const drawVisual = () => {
      if (!isPlaying) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        return;
      }

      analyser.getByteFrequencyData(dataArray);
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      const barWidth = 3;
      const barSpacing = 1;
      const totalBars = canvas.width;
      const smallSquareSize = 2;
      const silenceThreshold = 5;

      const centerY = canvas.height / 2;
      ctx.fillStyle = '#00cc00';

      for (let i = 0; i < totalBars; i++) {
        const dataIndex = Math.floor(i * (bufferLength / totalBars));
        const percent = dataArray[dataIndex] / 255;
        const height = canvas.height * percent;
        const x = i * (barWidth + barSpacing);

        if (height < silenceThreshold) {
          ctx.fillRect(x, centerY - smallSquareSize / 2, smallSquareSize, smallSquareSize);
        } else {
          ctx.fillRect(x, centerY - height / 2, barWidth, height);
        }
      }

      animationRef.current = requestAnimationFrame(drawVisual);
    };

    drawVisual();
  }, [isPlaying]);

  const handleResize = useCallback(() => {
    const canvas = canvasRef.current;
    if (canvas) {
      canvas.width = canvas.offsetWidth;
      canvas.height = canvas.offsetHeight;
    }
  }, []);

  useEffect(() => {
    handleResize();
    window.addEventListener('resize', handleResize);

    return () => {
      window.removeEventListener('resize', handleResize);
    };
  }, [handleResize]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const updateCurrentTime = () => {
      if (audio) setCurrentTime(audio.currentTime);
    };

    const updateDuration = () => {
      if (audio) setDuration(audio.duration);
    };

    audio.src = audioUrl;
    audio.load();

    const handleCanPlay = () => {
      if (!audioContextRef.current) {
        initAudio();
      }
      audio.play().then(() => setIsPlaying(true)).catch(logger.error);
    };

    const handleEnded = () => {
      setIsPlaying(false);
      onAudioEnd();
    };

    audio.addEventListener('canplay', handleCanPlay);
    audio.addEventListener('ended', handleEnded);
    audio.addEventListener('timeupdate', updateCurrentTime);
    audio.addEventListener('loadedmetadata', updateDuration);

    return () => {
      audio.removeEventListener('canplay', handleCanPlay);
      audio.removeEventListener('ended', handleEnded);
      audio.removeEventListener('timeupdate', updateCurrentTime);
      audio.removeEventListener('loadedmetadata', updateDuration);
      if (animationRef.current) {
        cancelAnimationFrame(animationRef.current);
      }
      if (audioContextRef.current) {
        audioContextRef.current.close();
      }
    };
  }, [audioUrl, initAudio, onAudioEnd]);

  useEffect(() => {
    if (isPlaying) {
      draw();
    } else if (animationRef.current) {
      cancelAnimationFrame(animationRef.current);
    }
  }, [isPlaying, draw]);

  const togglePlayPause = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (isPlaying) {
      audio.pause();
      setIsPlaying(false);
    } else {
      audio.play().then(() => setIsPlaying(true)).catch(logger.error);
    }
  };

  const seek = (time: number) => {
    const audio = audioRef.current;
    if (audio) audio.currentTime = time;
  };

  return {
    canvasRef,
    audioRef,
    isPlaying,
    currentTime,
    duration,
    togglePlayPause,
    seek,
  };
};

export default useAudioVisualizer;
