import { useEffect, useRef, useState } from 'react';
import { usePlayerStore } from '../stores/playerStore';
import { useSettingsStore } from '../stores/settingsStore';
import { drawWaveformToCanvas, getWaveformOrFallback, onWaveformUpgraded, WaveformDrawOptions } from '../utils/waveformCache';

interface UseSampleWaveformArgs {
  sampleId: number;
  waveformData?: unknown;
  filePath?: string;
  isAudio?: boolean;
  accentColor: string;
  isPlaying: boolean;
  duration?: number;
  hoverX?: number | null;
  drawOptions?: Partial<WaveformDrawOptions>;
}

/** Shared waveform lifecycle + live progress hook for list rows, grid cards and waveform rows */
export function useSampleWaveform({
  sampleId,
  waveformData,
  filePath,
  isAudio = true,
  accentColor,
  isPlaying,
  duration = 0,
  hoverX = null,
  drawOptions,
}: UseSampleWaveformArgs) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [isVisible, setIsVisible] = useState(true);
  const [version, setVersion] = useState(0);
  const [progressRatio, setProgressRatio] = useState(0);
  const currentTheme = useSettingsStore(s => s.theme);

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    setIsVisible(true);
    const observer = new IntersectionObserver(
      entries => { for (const e of entries) setIsVisible(e.isIntersecting); },
      { rootMargin: '120px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => onWaveformUpgraded(sampleId, () => setVersion(v => v + 1)), [sampleId]);

  // Live progress tracking only while this sample is actively playing (~20fps)
  useEffect(() => {
    if (!isPlaying) { setProgressRatio(0); return; }
    let raf = 0;
    let last = 0;
    const loop = (t: number) => {
      if (t - last >= 48) {
        last = t;
        const st = usePlayerStore.getState();
        const dur = st.duration > 0 ? st.duration : duration;
        setProgressRatio(dur > 0 ? Math.min(1, st.currentTime / dur) : 0);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [isPlaying, duration]);

  useEffect(() => {
    if (!isVisible || !isAudio || !canvasRef.current) return;
    const waveform = getWaveformOrFallback(sampleId, waveformData, filePath);
    drawWaveformToCanvas(canvasRef.current, waveform, {
      accentColor,
      isPlaying,
      progressRatio: isPlaying ? progressRatio : 0,
      hoverX,
      sampleId,
      ...drawOptions,
    });
  }, [isVisible, isAudio, sampleId, waveformData, filePath, accentColor, isPlaying, progressRatio, hoverX, version, currentTheme, JSON.stringify(drawOptions || {})]);

  return canvasRef;
}
