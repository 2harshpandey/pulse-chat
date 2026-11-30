import React, { useState, useEffect, useRef, useCallback } from 'react';
import { SPEEDS } from '../../constants';
import { sanitizeMediaUrl, getBlobUrl, isEditableElement, isNonTouchDevice } from '../../utils';
import { getVideoTimelinePercentFromKey } from '../../VideoPlayer';
import {
  AudioPreviewCard,
  AudioPreviewHeader,
  AudioPreviewArtwork,
  AudioPreviewMeta,
  AudioPreviewTitle,
  AudioPreviewSubRow,
  AudioPreviewBadge,
  AudioPreviewMetaText,
  AudioPreviewTimelineSection,
  AudioPreviewWaveformTrack,
  AudioPreviewWaveBar,
  AudioPreviewProgressTrack,
  AudioPreviewProgressFill,
  AudioPreviewProgressThumb,
  AudioPreviewTimeRow,
  AudioPreviewControlsRow,
  AudioPreviewTransportGroup,
  AudioPreviewPlayBtn,
  AudioPreviewIconBtn,
  AudioPreviewSpeedBtn,
  AudioPreviewVolumeGroup,
  AudioPreviewVolumeSlider,
  AudioPreviewErrorText,
} from '../../Chat.styles';

const WAVE_BAR_COUNT = 44;
const MAX_WAVEFORM_DECODE_BYTES = 25 * 1024 * 1024;

const DEFAULT_WAVE_BARS: number[] = Array.from({ length: WAVE_BAR_COUNT }, (_, i) => {
  const wave = Math.sin((i / WAVE_BAR_COUNT) * Math.PI * 3.2) * 0.35 + Math.cos(i * 0.9) * 0.2;
  return Math.max(0.18, Math.min(0.95, 0.48 + wave));
});

const formatAudioTime = (seconds: number): string => {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const totalSec = Math.floor(seconds);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
};

export interface AudioPreviewPlayerProps {
  file: File;
  ext: string;
  sizeLabel: string;
}

export const AudioPreviewPlayer: React.FC<AudioPreviewPlayerProps> = ({ file, ext, sizeLabel }) => {
  const audioRef = useRef<HTMLAudioElement>(null);
  const timelineRef = useRef<HTMLDivElement>(null);
  const rafRef = useRef<number | null>(null);
  const isScrubbingRef = useRef(false);
  const scrubCleanupRef = useRef<(() => void) | null>(null);
  const seekEndCleanupRef = useRef<(() => void) | null>(null);

  const src = sanitizeMediaUrl(getBlobUrl(file));
  const defaultSpeedIdx = Math.max(0, SPEEDS.indexOf(1));

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [isMuted, setIsMuted] = useState(false);
  const [isLooping, setIsLooping] = useState(false);
  const [speedIdx, setSpeedIdx] = useState(defaultSpeedIdx);
  const [waveBars, setWaveBars] = useState<number[]>(DEFAULT_WAVE_BARS);
  const [hasError, setHasError] = useState(false);
  // Track whether the user has explicitly tried to play (so we don't surface
  // spurious preload errors from Chromium on video/webm blobs recorded by
  // MediaRecorder, which report MEDIA_ERR_SRC_NOT_SUPPORTED during metadata
  // scanning even though playback succeeds).
  const hasAttemptedPlayRef = useRef(false);

  const durationRef = useRef(duration);
  durationRef.current = duration;
  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;
  const isLoopingRef = useRef(isLooping);
  isLoopingRef.current = isLooping;
  const speedIdxRef = useRef(speedIdx);
  speedIdxRef.current = speedIdx;
  const volumeRef = useRef(volume);
  volumeRef.current = volume;

  // Decode waveform peaks & fallback duration via Web Audio API when supported
  useEffect(() => {
    let cancelled = false;
    setWaveBars(DEFAULT_WAVE_BARS);

    const AudioCtx =
      typeof window !== 'undefined'
        ? window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
        : undefined;
    if (!AudioCtx || typeof file.arrayBuffer !== 'function' || file.size > MAX_WAVEFORM_DECODE_BYTES) return;

    let ctx: AudioContext | null = null;
    (async () => {
      try {
        const arrayBuf = await file.arrayBuffer();
        if (cancelled) return;
        ctx = new AudioCtx();
        const audioBuffer = await new Promise<AudioBuffer>((resolve, reject) => {
          const res = ctx!.decodeAudioData(arrayBuf.slice(0), resolve, reject);
          if (res && typeof (res as Promise<AudioBuffer>).then === 'function') {
            (res as Promise<AudioBuffer>).then(resolve, reject);
          }
        });
        if (cancelled) return;

        if (Number.isFinite(audioBuffer.duration) && audioBuffer.duration > 0) {
          setDuration((prev) => (prev > 0 ? prev : audioBuffer.duration));
        }

        const channel = audioBuffer.getChannelData(0);
        const blockSize = Math.max(1, Math.floor(channel.length / WAVE_BAR_COUNT));
        const peaks: number[] = [];
        let maxPeak = 0.01;
        for (let i = 0; i < WAVE_BAR_COUNT; i++) {
          const start = i * blockSize;
          const end = Math.min(channel.length, start + blockSize);
          let sum = 0;
          for (let j = start; j < end; j++) {
            sum += Math.abs(channel[j]);
          }
          const avg = sum / Math.max(1, end - start);
          peaks.push(avg);
          if (avg > maxPeak) maxPeak = avg;
        }
        setWaveBars(peaks.map((p) => Math.max(0.14, Math.min(1, p / maxPeak))));
      } catch {
        // Fallback deterministic bars remain when codec isn't supported by decodeAudioData
      } finally {
        if (ctx) {
          ctx.close().catch(() => {});
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [file]);

  const stopRaf = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const finishPlayback = useCallback(() => {
    const audio = audioRef.current;
    stopRaf();
    if (audio) {
      if (isLoopingRef.current) {
        audio.currentTime = 0;
        setCurrentTime(0);
        Promise.resolve(audio.play()).catch(() => setIsPlaying(false));
        return;
      }
      try {
        audio.pause();
        audio.currentTime = 0;
      } catch {}
    }
    setIsPlaying(false);
    setCurrentTime(0);
  }, [stopRaf]);

  // Smooth progress updates while playing
  useEffect(() => {
    if (!isPlaying) {
      stopRaf();
      return;
    }
    const tick = () => {
      const audio = audioRef.current;
      if (audio && !isScrubbingRef.current) {
        const finiteDur =
          Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : durationRef.current;
        if (!audio.paused && finiteDur >= 0.1 && audio.currentTime >= finiteDur - 0.04) {
          finishPlayback();
          return;
        }
        setCurrentTime(audio.currentTime);
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return stopRaf;
  }, [isPlaying, stopRaf, finishPlayback]);

  // Cleanup audio & probes on unmount (avoid removing src so React 18 StrictMode remounts cleanly)
  useEffect(() => {
    const audio = audioRef.current;
    if (audio && src && !audio.getAttribute('src')) {
      audio.src = src;
    }
    setHasError(false);
    hasAttemptedPlayRef.current = false;
    return () => {
      stopRaf();
      if (scrubCleanupRef.current) {
        scrubCleanupRef.current();
        scrubCleanupRef.current = null;
      }
      if (seekEndCleanupRef.current) {
        seekEndCleanupRef.current();
        seekEndCleanupRef.current = null;
      }
      if (audio) {
        try {
          audio.pause();
        } catch {}
      }
    };
  }, [stopRaf, src]);

  const syncFiniteDuration = useCallback((audio: HTMLAudioElement) => {
    if (Number.isFinite(audio.duration) && audio.duration > 0) {
      setDuration(audio.duration);
      return true;
    }
    return false;
  }, []);

  const handleLoadedMetadata = () => {
    const audio = audioRef.current;
    if (!audio) return;
    setHasError(false);
    try {
      audio.playbackRate = SPEEDS[speedIdxRef.current] ?? 1;
    } catch {}

    if (syncFiniteDuration(audio)) return;

    // Chromium MediaRecorder WebM blobs report duration === Infinity until seeked to end
    if (audio.duration === Infinity && !isPlayingRef.current) {
      if (seekEndCleanupRef.current) seekEndCleanupRef.current();
      const onSeekEnd = () => {
        audio.removeEventListener('timeupdate', onSeekEnd);
        audio.removeEventListener('seeked', onSeekEnd);
        seekEndCleanupRef.current = null;
        syncFiniteDuration(audio);
        if (audio.paused && !isPlayingRef.current) {
          try {
            audio.currentTime = 0;
          } catch {}
          setCurrentTime(0);
        }
      };
      seekEndCleanupRef.current = () => {
        audio.removeEventListener('timeupdate', onSeekEnd);
        audio.removeEventListener('seeked', onSeekEnd);
      };
      audio.addEventListener('timeupdate', onSeekEnd);
      audio.addEventListener('seeked', onSeekEnd);
      try {
        audio.currentTime = 1e101;
      } catch {}
    }
  };

  const handleTimeUpdate = () => {
    const audio = audioRef.current;
    if (!audio || isScrubbingRef.current) return;
    syncFiniteDuration(audio);
    const effectiveDur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : durationRef.current;
    if (!audio.paused && effectiveDur >= 0.1 && audio.currentTime >= effectiveDur - 0.04) {
      finishPlayback();
      return;
    }
    setCurrentTime(audio.currentTime);
  };

  const seekToTime = useCallback((targetTime: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    const effectiveDur =
      Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : durationRef.current;
    const clamped = effectiveDur > 0 ? Math.min(Math.max(targetTime, 0), effectiveDur) : Math.max(targetTime, 0);
    try {
      audio.currentTime = clamped;
    } catch {}
    setCurrentTime(clamped);
  }, []);

  const seekBySeconds = useCallback(
    (delta: number) => {
      const audio = audioRef.current;
      if (!audio) return;
      seekToTime(audio.currentTime + delta);
    },
    [seekToTime]
  );

  const seekToPercent = useCallback(
    (percent: number) => {
      const audio = audioRef.current;
      if (!audio) return;
      const effectiveDur =
        Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : durationRef.current;
      if (effectiveDur <= 0 && percent > 0) return;
      const ratio = Math.min(Math.max(percent, 0), 100) / 100;
      seekToTime(effectiveDur * ratio);
    },
    [seekToTime]
  );

  const togglePlay = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || hasError) return;
    if (audio.paused) {
      hasAttemptedPlayRef.current = true;
      try {
        audio.playbackRate = SPEEDS[speedIdxRef.current] ?? 1;
      } catch {}
      Promise.resolve(audio.play())
        .then(() => setIsPlaying(true))
        .catch(() => {
          // play() rejected — format is genuinely unplayable in this browser
          hasAttemptedPlayRef.current = false;
          setIsPlaying(false);
          setHasError(true);
        });
    } else {
      audio.pause();
      setIsPlaying(false);
    }
  }, [hasError]);

  const toggleMute = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const nextMuted = !audio.muted;
    audio.muted = nextMuted;
    setIsMuted(nextMuted);
  }, []);

  const toggleLoop = useCallback(() => {
    setIsLooping((prev) => {
      const next = !prev;
      if (audioRef.current) audioRef.current.loop = next;
      return next;
    });
  }, []);

  const stepSpeed = useCallback((delta?: -1 | 1) => {
    setSpeedIdx((prev) => {
      const nextIdx =
        typeof delta === 'number'
          ? Math.max(0, Math.min(SPEEDS.length - 1, prev + delta))
          : (prev + 1) % SPEEDS.length;
      if (audioRef.current) {
        try {
          audioRef.current.playbackRate = SPEEDS[nextIdx];
        } catch {}
      }
      return nextIdx;
    });
  }, []);

  const handleVolumeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const nextVol = parseFloat(e.target.value);
    setVolume(nextVol);
    const audio = audioRef.current;
    if (!audio) return;
    try {
      audio.volume = nextVol;
      audio.muted = nextVol === 0;
    } catch {}
    setIsMuted(nextVol === 0);
  };

  const stepVolume = useCallback((delta: number) => {
    const audio = audioRef.current;
    const current = typeof audio?.volume === 'number' ? audio.volume : volumeRef.current;
    const next = Math.round(Math.min(1, Math.max(0, current + delta)) * 100) / 100;
    if (audio) {
      try {
        audio.volume = next;
        if (delta > 0 && audio.muted && next > 0) audio.muted = false;
        if (next === 0) audio.muted = true;
      } catch {}
      setIsMuted(audio.muted);
    } else {
      if (delta > 0 && next > 0) setIsMuted(false);
      if (next === 0) setIsMuted(true);
    }
    setVolume(next);
  }, []);

  const handleVolumeWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    e.stopPropagation();
    stepVolume(e.deltaY < 0 ? 0.05 : -0.05);
  };

  const handleTimelinePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (hasError) return;
    const targetEl = timelineRef.current || e.currentTarget;
    if (!targetEl) return;
    e.preventDefault();
    isScrubbingRef.current = true;

    const updateFromClientX = (clientX: number) => {
      const rect = targetEl.getBoundingClientRect();
      if (rect.width <= 0) return;
      const ratio = Math.min(Math.max((clientX - rect.left) / rect.width, 0), 1);
      const effectiveDur = durationRef.current;
      if (effectiveDur > 0) {
        seekToTime(effectiveDur * ratio);
      }
    };

    updateFromClientX(e.clientX);

    if (scrubCleanupRef.current) {
      scrubCleanupRef.current();
    }
    const onMove = (ev: PointerEvent) => updateFromClientX(ev.clientX);
    const cleanup = () => {
      isScrubbingRef.current = false;
      scrubCleanupRef.current = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
    };
    scrubCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);
  };

  // Desktop keyboard shortcuts while previewing audio (ignored while typing in caption input)
  useEffect(() => {
    if (typeof window === 'undefined' || !isNonTouchDevice()) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || (e as unknown as { isComposing?: boolean }).isComposing || e.keyCode === 229) return;
      const activeEl = document.activeElement as HTMLElement | null;
      if (isEditableElement(activeEl)) return;

      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        if (e.code === 'BracketLeft' || e.key === '[') {
          e.preventDefault();
          e.stopPropagation();
          stepSpeed(-1);
          return;
        }
        if (e.code === 'BracketRight' || e.key === ']') {
          e.preventDefault();
          e.stopPropagation();
          stepSpeed(1);
          return;
        }
      }

      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      const lowerKey = e.key.toLowerCase();

      if (lowerKey === 'p' || e.key === ' ' || e.code === 'Space') {
        e.preventDefault();
        e.stopPropagation();
        togglePlay();
        return;
      }
      if (lowerKey === 'm') {
        e.preventDefault();
        e.stopPropagation();
        toggleMute();
        return;
      }
      if (lowerKey === 'l') {
        e.preventDefault();
        e.stopPropagation();
        toggleLoop();
        return;
      }

      if (e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        stepVolume(0.1);
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        stepVolume(-0.1);
        return;
      }

      const isRangeInput =
        activeEl?.tagName === 'INPUT' && (activeEl as HTMLInputElement).type?.toLowerCase() === 'range';

      if (e.key === 'ArrowLeft' && !isRangeInput) {
        e.preventDefault();
        e.stopPropagation();
        seekBySeconds(-10);
        return;
      }
      if (e.key === 'ArrowRight' && !isRangeInput) {
        e.preventDefault();
        e.stopPropagation();
        seekBySeconds(10);
        return;
      }
      const timelinePercent = getVideoTimelinePercentFromKey(e);
      if (timelinePercent !== null) {
        e.preventDefault();
        e.stopPropagation();
        seekToPercent(timelinePercent);
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [togglePlay, toggleMute, toggleLoop, seekBySeconds, seekToPercent, stepSpeed, stepVolume]);

  const progressRatio = duration > 0 ? Math.min(Math.max(currentTime / duration, 0), 1) : 0;
  const progressPercent = `${(progressRatio * 100).toFixed(2)}%`;
  const showTooltips = isNonTouchDevice();

  return (
    <AudioPreviewCard data-testid="audio-preview-player">
      <audio
        ref={audioRef}
        src={src}
        preload="none"
        playsInline
        onLoadedMetadata={handleLoadedMetadata}
        onDurationChange={() => {
          if (audioRef.current) syncFiniteDuration(audioRef.current);
        }}
        onTimeUpdate={handleTimeUpdate}
        onPlay={() => {
          setIsPlaying(true);
          if (audioRef.current) {
            try {
              audioRef.current.playbackRate = SPEEDS[speedIdxRef.current] ?? 1;
            } catch {}
          }
        }}
        onPause={() => setIsPlaying(false)}
        onEnded={finishPlayback}
        onError={() => {
          // Only surface as a hard error if:
          // 1. The src attribute is set (not a StrictMode remount flush), AND
          // 2. The user has explicitly tried to play the file.
          // This suppresses spurious MEDIA_ERR_SRC_NOT_SUPPORTED fired by Chromium
          // during preload metadata scanning of video/webm blobs recorded by
          // MediaRecorder (voice messages) — those blobs are fully playable but
          // their MIME type confuses the audio element's preload sniffer.
          if (!audioRef.current?.getAttribute('src')) return;
          if (!hasAttemptedPlayRef.current) return;
          setIsPlaying(false);
          setHasError(true);
        }}
      />

      <AudioPreviewHeader>
        <AudioPreviewArtwork $isPlaying={isPlaying} aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M9 18V5l12-2v13" />
            <circle cx="6" cy="18" r="3" />
            <circle cx="18" cy="16" r="3" />
          </svg>
        </AudioPreviewArtwork>
        <AudioPreviewMeta>
          <AudioPreviewTitle title={file.name}>{file.name}</AudioPreviewTitle>
          <AudioPreviewSubRow>
            {ext && <AudioPreviewBadge>{ext}</AudioPreviewBadge>}
            <AudioPreviewMetaText>{sizeLabel}</AudioPreviewMetaText>
            <AudioPreviewMetaText aria-hidden="true">&bull;</AudioPreviewMetaText>
            <AudioPreviewMetaText>Audio Preview</AudioPreviewMetaText>
          </AudioPreviewSubRow>
        </AudioPreviewMeta>
      </AudioPreviewHeader>

      {hasError ? (
        <AudioPreviewErrorText>
          Audio preview is unavailable in this browser for this format, but you can still send the file.
        </AudioPreviewErrorText>
      ) : (
        <AudioPreviewTimelineSection>
          <AudioPreviewWaveformTrack
            ref={timelineRef}
            role="slider"
            tabIndex={0}
            aria-label="Audio timeline"
            aria-valuemin={0}
            aria-valuemax={Math.round(duration || 0)}
            aria-valuenow={Math.round(currentTime)}
            onPointerDown={handleTimelinePointerDown}
          >
            {waveBars.map((heightRatio, i) => {
              const barProgress = (i + 0.5) / waveBars.length;
              return (
                <AudioPreviewWaveBar
                  key={i}
                  $active={progressRatio > 0 && barProgress <= progressRatio}
                  style={{ height: `${Math.round(heightRatio * 100)}%` }}
                />
              );
            })}
          </AudioPreviewWaveformTrack>

          <AudioPreviewProgressTrack
            onPointerDown={handleTimelinePointerDown}
            aria-hidden="true"
          >
            <AudioPreviewProgressFill style={{ width: progressPercent }} />
            <AudioPreviewProgressThumb style={{ left: progressPercent }} />
          </AudioPreviewProgressTrack>

          <AudioPreviewTimeRow>
            <span data-testid="audio-preview-current-time">{formatAudioTime(currentTime)}</span>
            <span data-testid="audio-preview-duration">{formatAudioTime(duration)}</span>
          </AudioPreviewTimeRow>
        </AudioPreviewTimelineSection>
      )}

      <AudioPreviewControlsRow>
        <AudioPreviewVolumeGroup onWheel={handleVolumeWheel}>
          <AudioPreviewIconBtn
            type="button"
            onClick={toggleMute}
            title={showTooltips ? (isMuted ? 'Unmute (M) · ↑/↓ Volume' : 'Mute (M) · ↑/↓ Volume') : (isMuted ? 'Unmute' : 'Mute')}
            aria-label={isMuted ? 'Unmute' : 'Mute'}
            disabled={hasError}
          >
            {isMuted || volume === 0 ? (
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                <line x1="23" y1="9" x2="17" y2="15" />
                <line x1="17" y1="9" x2="23" y2="15" />
              </svg>
            ) : (
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
              </svg>
            )}
          </AudioPreviewIconBtn>
          <AudioPreviewVolumeSlider
            type="range"
            min={0}
            max={1}
            step={0.02}
            value={isMuted ? 0 : volume}
            onChange={handleVolumeChange}
            aria-label="Volume"
            title={showTooltips ? 'Volume (↑/↓)' : 'Volume'}
            disabled={hasError}
          />
        </AudioPreviewVolumeGroup>

        <AudioPreviewTransportGroup>
          <AudioPreviewIconBtn
            type="button"
            onClick={() => seekBySeconds(-10)}
            title={showTooltips ? 'Back 10s (←)' : 'Back 10s'}
            aria-label="Back 10 seconds"
            disabled={hasError}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
              <polyline points="3 3.5 3 8 7.5 8" />
              <path d="M9.1 10.8L10.3 9.8V15" strokeWidth="1.6" />
              <rect x="12.1" y="9.8" width="3.2" height="5.2" rx="1.6" strokeWidth="1.6" />
            </svg>
          </AudioPreviewIconBtn>

          <AudioPreviewPlayBtn
            type="button"
            onClick={togglePlay}
            title={showTooltips ? (isPlaying ? 'Pause (Space or P)' : 'Play (Space or P)') : (isPlaying ? 'Pause' : 'Play')}
            aria-label={isPlaying ? 'Pause' : 'Play'}
            disabled={hasError}
          >
            {isPlaying ? (
              <svg viewBox="0 0 24 24" fill="currentColor">
                <rect x="6" y="4" width="4" height="16" rx="1" />
                <rect x="14" y="4" width="4" height="16" rx="1" />
              </svg>
            ) : (
              <svg viewBox="0 0 24 24" fill="currentColor" style={{ marginLeft: '2px' }}>
                <polygon points="5 3 19 12 5 21 5 3" />
              </svg>
            )}
          </AudioPreviewPlayBtn>

          <AudioPreviewIconBtn
            type="button"
            onClick={() => seekBySeconds(10)}
            title={showTooltips ? 'Forward 10s (→)' : 'Forward 10s'}
            aria-label="Forward 10 seconds"
            disabled={hasError}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 12a9 9 0 1 1-3-6.7L21 8" />
              <polyline points="21 3.5 21 8 16.5 8" />
              <path d="M9.1 10.8L10.3 9.8V15" strokeWidth="1.6" />
              <rect x="12.1" y="9.8" width="3.2" height="5.2" rx="1.6" strokeWidth="1.6" />
            </svg>
          </AudioPreviewIconBtn>
        </AudioPreviewTransportGroup>

        <AudioPreviewTransportGroup>
          <AudioPreviewIconBtn
            type="button"
            $active={isLooping}
            onClick={toggleLoop}
            title={showTooltips ? (isLooping ? 'Loop on (L)' : 'Loop off (L)') : (isLooping ? 'Loop on' : 'Loop off')}
            aria-label={isLooping ? 'Disable loop' : 'Enable loop'}
            disabled={hasError}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="17 1 21 5 17 9" />
              <path d="M3 11V9a4 4 0 0 1 4-4h14" />
              <polyline points="7 23 3 19 7 15" />
              <path d="M21 13v2a4 4 0 0 1-4 4H3" />
            </svg>
          </AudioPreviewIconBtn>

          <AudioPreviewSpeedBtn
            type="button"
            onClick={() => stepSpeed()}
            title={showTooltips ? 'Playback speed (Alt+[ or Alt+] to adjust)' : 'Playback speed'}
            aria-label="Playback speed"
            disabled={hasError}
          >
            {SPEEDS[speedIdx]}x
          </AudioPreviewSpeedBtn>
        </AudioPreviewTransportGroup>
      </AudioPreviewControlsRow>
    </AudioPreviewCard>
  );
};
