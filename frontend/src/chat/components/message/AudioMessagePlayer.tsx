import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import type { Message } from '../../types';
import {
  sanitizeMediaUrl,
  formatMediaSize,
  audioDurationCache,
  setAudioDurationCache,
  isCloudinaryUrl,
  isBlobUrlRevoked,
  subscribeBlobUrlRevoked,
  observeViewportVisibility,
  preserveKeyboardFocus,
  nonTouchTabIndex,
  isNonTouchDevice,
} from '../../utils';
import { renderTextWithLinks } from '../../utils/urlLinkUtils';
import { MessageText } from '../../ChatStyledComponents';
import { sendClientDiagnostic } from '../../telemetry';
import {
  PlayerContainer,
  AudioPlayerCard,
  AudioCaptionContainer,
  PlayPauseButton,
  WaveformWrapper,
  UnavailableTrack,
  UnavailableBadge,
  WaveformBarsContainer,
  WaveformBar,
  InfoRow,
  TimerText,
  RightControls,
  SpeedButton,
  MicTypeBadge,
} from '../../styles/chat.audio.styles';

// --- Global Audio Coordinator ---
// Ensures only one audio message plays at a time across the entire chat.
type AudioPauseListener = () => void;
type AudioSpeedStepper = (delta: -1 | 1) => void;

class AudioPlaybackCoordinator {
  private activeId: string | null = null;
  private pauseActive: AudioPauseListener | null = null;
  private stepSpeedActive: AudioSpeedStepper | null = null;

  play(id: string, pauseFn: AudioPauseListener, stepSpeedFn?: AudioSpeedStepper) {
    if (this.activeId && this.activeId !== id && this.pauseActive) {
      try { this.pauseActive(); } catch {}
    }
    this.activeId = id;
    this.pauseActive = pauseFn;
    this.stepSpeedActive = stepSpeedFn ?? null;
  }

  stepActiveSpeed(delta: -1 | 1): boolean {
    if (!this.activeId || !this.stepSpeedActive) return false;
    try {
      this.stepSpeedActive(delta);
      return true;
    } catch {
      return false;
    }
  }

  stop(id?: string) {
    if (!id || this.activeId === id) {
      if (this.pauseActive) {
        try { this.pauseActive(); } catch {}
      }
      this.activeId = null;
      this.pauseActive = null;
      this.stepSpeedActive = null;
    }
  }

  release(id: string) {
    if (this.activeId === id) {
      this.activeId = null;
      this.pauseActive = null;
      this.stepSpeedActive = null;
    }
  }
}
export const audioCoordinator = new AudioPlaybackCoordinator();

// Helper to format seconds as m:ss
export const formatAudioDuration = (totalSeconds: number): string => {
  if (!totalSeconds || isNaN(totalSeconds) || !isFinite(totalSeconds) || totalSeconds < 0) {
    return '0:00';
  }
  const mins = Math.floor(totalSeconds / 60);
  const secs = Math.floor(totalSeconds % 60);
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
};

// Generates a deterministic, natural waveform for any audio without precomputed waveform data
export const generateDeterministicWaveform = (seedStr: string, barsCount = 34): number[] => {
  let hash = 0;
  for (let i = 0; i < seedStr.length; i++) {
    hash = ((hash << 5) - hash) + seedStr.charCodeAt(i);
    hash |= 0;
  }
  const bars: number[] = [];
  for (let i = 0; i < barsCount; i++) {
    // Generate organic voice-like bar heights
    const pseudoRandom = Math.abs(Math.sin(hash + i * 1.35));
    const envelope = Math.sin((i / (barsCount - 1)) * Math.PI);
    const height = 0.18 + 0.72 * (pseudoRandom * 0.7 + envelope * 0.3);
    bars.push(Math.round(Math.max(0.16, Math.min(0.96, height)) * 100) / 100);
  }
  return bars;
};

export interface AudioMessagePlayerProps {
  msg: Message;
  sender?: 'me' | 'other';
  isSelectModeActive?: boolean;
}

export const AudioMessagePlayer: React.FC<AudioMessagePlayerProps> = React.memo(({
  msg,
  sender = 'other',
  isSelectModeActive = false,
}) => {
  const playerContainerRef = useRef<HTMLDivElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const waveformRef = useRef<HTMLDivElement | null>(null);
  const [isNearViewport, setIsNearViewport] = useState(true);
  const hadAttachedSrcRef = useRef(false);

  useEffect(() => {
    return observeViewportVisibility(playerContainerRef.current, (visible) => {
      setIsNearViewport(visible);
    });
  }, []);

  const coordinatorId = (msg as any).clientTempId || msg.id;
  const isSelf = sender === 'me';
  const rawBlobCandidate =
    isSelf && msg.url && msg.url.startsWith('blob:')
      ? msg.url
      : isSelf && msg.isUploading && (msg as any).localBlobUrl
        ? ((msg as any).localBlobUrl as string)
        : null;
  const usableBlobCandidate = rawBlobCandidate && !isBlobUrlRevoked(rawBlobCandidate) ? rawBlobCandidate : null;

  // Retain the local blob URL (if available and unrevoked) strictly for the sender during upload
  // Transitioning to remote Cloudinary message never aborts playback for the sender,
  // but remote clients must never receive or attempt to load client-local blob URLs.
  const localBlobUrlRef = useRef<string | null>(usableBlobCandidate);

  if (usableBlobCandidate && !localBlobUrlRef.current) {
    localBlobUrlRef.current = usableBlobCandidate;
  }

  if ((!isSelf || (localBlobUrlRef.current && isBlobUrlRevoked(localBlobUrlRef.current))) && localBlobUrlRef.current) {
    localBlobUrlRef.current = null;
  }

  const [hasFallbackToMp3, setHasFallbackToMp3] = useState(false);
  const hasFallbackToMp3Ref = useRef(false);
  const [hasRevokedLocalBlob, setHasRevokedLocalBlob] = useState(() =>
    Boolean(rawBlobCandidate && isBlobUrlRevoked(rawBlobCandidate))
  );

  const activeSrc = useMemo(() => {
    if (isSelf && !hasRevokedLocalBlob && localBlobUrlRef.current && !isBlobUrlRevoked(localBlobUrlRef.current)) {
      return localBlobUrlRef.current;
    }
    const cleanUrl = sanitizeMediaUrl(msg.url || '');
    if (hasFallbackToMp3 && cleanUrl && isCloudinaryUrl(cleanUrl) && /\.webm(\?|$)/i.test(cleanUrl)) {
      return cleanUrl.replace(/\.webm(\?|$)/i, '.mp3$1');
    }
    return cleanUrl;
  }, [isSelf, msg.url, hasFallbackToMp3, hasRevokedLocalBlob]);

  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const isPlayingRef = useRef(isPlaying);
  useEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);

  const playAttemptIdRef = useRef(0);
  const pendingAutoPlayRef = useRef(false);
  const pendingMp3AutoPlayRef = useRef(false);
  const mp3HandledSyncRef = useRef(false);
  const deferredBlobRevokeRef = useRef(false);
  const abortRetryCleanupRef = useRef<(() => void) | null>(null);
  const seekEndCleanupRef = useRef<(() => void) | null>(null);
  const speedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [currentTime, setCurrentTime] = useState(0);

  // Release native OS media decoder & network buffer when scrolled far off-screen and idle.
  // Never unload while playing, buffering, paused mid-track (currentTime > 0), or using a live blob.
  const isKeepingBlob = Boolean(
    isSelf && !hasRevokedLocalBlob && localBlobUrlRef.current && !isBlobUrlRevoked(localBlobUrlRef.current)
  );
  const shouldAttachAudioSrc = Boolean(
    activeSrc && (isNearViewport || isPlaying || isBuffering || currentTime > 0 || isKeepingBlob)
  );
  const shouldAttachAudioSrcRef = useRef(shouldAttachAudioSrc);
  shouldAttachAudioSrcRef.current = shouldAttachAudioSrc;

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (shouldAttachAudioSrc) {
      hadAttachedSrcRef.current = true;
      return;
    }
    if (hadAttachedSrcRef.current) {
      hadAttachedSrcRef.current = false;
      try {
        audio.removeAttribute('src');
        audio.load();
      } catch {}
    }
  }, [shouldAttachAudioSrc]);
  const [audioDuration, setAudioDuration] = useState<number>(() => {
    if (msg.duration && msg.duration > 0) return msg.duration;
    if (msg.id && audioDurationCache.has(msg.id)) return audioDurationCache.get(msg.id)!;
    if (coordinatorId && audioDurationCache.has(coordinatorId)) return audioDurationCache.get(coordinatorId)!;
    if (msg.url && audioDurationCache.has(msg.url)) return audioDurationCache.get(msg.url)!;
    return 0;
  });
  const [playbackSpeed, setPlaybackSpeed] = useState<1 | 1.5 | 2>(1);
  const [isSpeedBouncing, setIsSpeedBouncing] = useState(false);
  const [hasLoadError, setHasLoadError] = useState(false);
  const [isShaking, setIsShaking] = useState(false);
  const shakeTimerRef = useRef<NodeJS.Timeout | null>(null);

  const triggerShake = useCallback(() => {
    setIsShaking(true);
    if (shakeTimerRef.current) clearTimeout(shakeTimerRef.current);
    shakeTimerRef.current = setTimeout(() => {
      setIsShaking(false);
      shakeTimerRef.current = null;
    }, 450);
  }, []);

  useEffect(() => {
    hasFallbackToMp3Ref.current = false;
    setHasFallbackToMp3(false);
  }, [msg.url]);

  useEffect(() => {
    setHasLoadError(false);
    return () => {
      if (seekEndCleanupRef.current) {
        seekEndCleanupRef.current();
        seekEndCleanupRef.current = null;
      }
    };
  }, [activeSrc]);

  // React cleanly when background blob revocation fires after upload finishes.
  // If idle, swap immediately from revoked blob: URL to Cloudinary URL before user clicks play;
  // if actively playing, defer the swap until playback pauses/ends so audio never stutters mid-playback.
  useEffect(() => {
    return subscribeBlobUrlRevoked((revokedUrl) => {
      if (localBlobUrlRef.current !== revokedUrl) return;
      if (isPlayingRef.current || pendingAutoPlayRef.current) {
        deferredBlobRevokeRef.current = true;
        return;
      }
      localBlobUrlRef.current = null;
      setHasRevokedLocalBlob(true);
    });
  }, []);

  useEffect(() => {
    if (msg.duration && msg.duration > 0) {
      setAudioDuration(msg.duration);
      if (msg.id) setAudioDurationCache(msg.id, msg.duration);
      if (coordinatorId) setAudioDurationCache(coordinatorId, msg.duration);
      if (msg.url) setAudioDurationCache(msg.url, msg.duration);
    }
  }, [msg.id, coordinatorId, msg.url, msg.duration]);

  // Immediately buffer local blob recordings so clicking play is instantaneous
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (activeSrc && activeSrc.startsWith('blob:')) {
      try {
        audio.load();
      } catch {}
    }
  }, [activeSrc]);

  // Fallback / Precomputed waveform bars
  const waveformBars = useMemo(() => {
    if (Array.isArray(msg.waveform) && msg.waveform.length >= 16) {
      return msg.waveform;
    }
    return generateDeterministicWaveform((msg as any).clientTempId || msg.id || msg.url || 'pulse_voice', 34);
  }, [msg.waveform, (msg as any).clientTempId, msg.id, msg.url]);

  // Handle global coordinator pause
  const handleCoordinatorPause = useCallback(() => {
    playAttemptIdRef.current += 1;
    pendingAutoPlayRef.current = false;
    pendingMp3AutoPlayRef.current = false;
    if (abortRetryCleanupRef.current) {
      abortRetryCleanupRef.current();
      abortRetryCleanupRef.current = null;
    }
    if (audioRef.current && !audioRef.current.paused) {
      try { audioRef.current.pause(); } catch {}
    }
    setIsPlaying(false);
    setIsBuffering(false);
    if (deferredBlobRevokeRef.current) {
      deferredBlobRevokeRef.current = false;
      localBlobUrlRef.current = null;
      setHasRevokedLocalBlob(true);
    }
  }, []);

  // Sync duration when loaded
  const handleLoadedMetadata = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (playbackSpeed !== 1) {
      try { audio.playbackRate = playbackSpeed; } catch {}
    }
    if (audio.duration && !isNaN(audio.duration) && isFinite(audio.duration)) {
      setAudioDuration(audio.duration);
      if (msg.id) setAudioDurationCache(msg.id, audio.duration);
      if (coordinatorId) setAudioDurationCache(coordinatorId, audio.duration);
      if (msg.url) setAudioDurationCache(msg.url, audio.duration);
      if (audio.paused && !isPlayingRef.current && !pendingAutoPlayRef.current && audio.currentTime !== 0) {
        audio.currentTime = 0;
        setCurrentTime(0);
      }
    } else if (
      audio.duration === Infinity &&
      (!msg.duration || msg.duration <= 0) &&
      !isPlayingRef.current &&
      !pendingAutoPlayRef.current
    ) {
      // Chromium WebM duration fix: seek to end then reset, only if duration wasn't already provided
      if (seekEndCleanupRef.current) {
        seekEndCleanupRef.current();
      }
      const onSeekEnd = () => {
        audio.removeEventListener('timeupdate', onSeekEnd);
        audio.removeEventListener('seeked', onSeekEnd);
        seekEndCleanupRef.current = null;
        if (audio.duration && isFinite(audio.duration)) {
          setAudioDuration(audio.duration);
          if (msg.id) setAudioDurationCache(msg.id, audio.duration);
          if (coordinatorId) setAudioDurationCache(coordinatorId, audio.duration);
          if (msg.url) setAudioDurationCache(msg.url, audio.duration);
        }
        if (audio.paused && !isPlayingRef.current && !pendingAutoPlayRef.current) {
          audio.currentTime = 0;
          setCurrentTime(0);
        }
      };
      seekEndCleanupRef.current = () => {
        audio.removeEventListener('timeupdate', onSeekEnd);
        audio.removeEventListener('seeked', onSeekEnd);
      };
      audio.addEventListener('timeupdate', onSeekEnd);
      audio.addEventListener('seeked', onSeekEnd);
      try { audio.currentTime = 1e101; } catch {}
    } else if (msg.duration && msg.duration > 0) {
      setAudioDuration(msg.duration);
      if (msg.id) setAudioDurationCache(msg.id, msg.duration);
      if (coordinatorId) setAudioDurationCache(coordinatorId, msg.duration);
      if (msg.url) setAudioDurationCache(msg.url, msg.duration);
      if (audio.paused && !isPlayingRef.current && !pendingAutoPlayRef.current && audio.currentTime !== 0) {
        audio.currentTime = 0;
        setCurrentTime(0);
      }
    }
  };

  const handleTimeUpdate = () => {
    const audio = audioRef.current;
    if (!audio) return;

    const effectiveTotal = audioDuration || (audio.duration && isFinite(audio.duration) ? audio.duration : 0);

    // In Chromium, MediaRecorder WebM blobs have duration Infinity, so native 'ended' doesn't fire.
    // Trigger clean end when currentTime reaches or passes known duration.
    if (effectiveTotal > 0 && audio.currentTime >= effectiveTotal) {
      handleEnded();
      return;
    }

    setCurrentTime(audio.currentTime);
    if (!audioDuration || !isFinite(audioDuration)) {
      if (audio.duration && isFinite(audio.duration)) {
        setAudioDuration(audio.duration);
      }
    }
  };

  const handleEnded = () => {
    playAttemptIdRef.current += 1;
    pendingAutoPlayRef.current = false;
    pendingMp3AutoPlayRef.current = false;
    const audio = audioRef.current;
    if (audio) {
      try {
        audio.pause();
        audio.currentTime = 0;
      } catch {}
    }
    setIsPlaying(false);
    setIsBuffering(false);
    setCurrentTime(0);
    audioCoordinator.stop(coordinatorId);
    if (deferredBlobRevokeRef.current) {
      deferredBlobRevokeRef.current = false;
      localBlobUrlRef.current = null;
      setHasRevokedLocalBlob(true);
    }
    sendClientDiagnostic('audio_ended', {
      messageId: msg.id,
      totalDuration: Math.round(audioDuration || 0),
    });
  };

  const handleNativePause = () => {
    if (audioRef.current?.ended) return;
    // Sync React UI if mobile OS / browser paused audio externally (lock screen, phone call, background tab)
    if (!pendingAutoPlayRef.current) {
      setIsPlaying(false);
      setIsBuffering(false);
      audioCoordinator.release(coordinatorId);
      if (deferredBlobRevokeRef.current) {
        deferredBlobRevokeRef.current = false;
        localBlobUrlRef.current = null;
        setHasRevokedLocalBlob(true);
      }
    }
  };

  const handleAudioError = () => {
    if (abortRetryCleanupRef.current) {
      abortRetryCleanupRef.current();
      abortRetryCleanupRef.current = null;
    }
    sendClientDiagnostic('audio_error', {
      messageId: msg.id,
      url: msg.url,
      hasFallbackToMp3,
    });
    if (msg.isUploading || !activeSrc || !shouldAttachAudioSrcRef.current) {
      return;
    }
    if (localBlobUrlRef.current) {
      const shouldResumePlay = pendingAutoPlayRef.current || isPlayingRef.current;
      localBlobUrlRef.current = null;
      deferredBlobRevokeRef.current = false;
      setHasRevokedLocalBlob(true);
      setHasLoadError(false);
      if (msg.url && !msg.url.startsWith('blob:') && audioRef.current) {
        const remoteUrl = sanitizeMediaUrl(msg.url);
        if (remoteUrl) {
          audioRef.current.src = remoteUrl;
          try { audioRef.current.load(); } catch {}
          if (shouldResumePlay) {
            const attemptId = playAttemptIdRef.current;
            const playPromise = audioRef.current.play();
            if (playPromise !== undefined) {
              playPromise
                .then(() => {
                  if (playAttemptIdRef.current !== attemptId) return;
                  pendingAutoPlayRef.current = false;
                  setIsBuffering(false);
                  setIsPlaying(true);
                  setHasLoadError(false);
                })
                .catch((err) => {
                  if (playAttemptIdRef.current !== attemptId) return;
                  if (err?.name !== 'AbortError') {
                    pendingAutoPlayRef.current = false;
                    setIsBuffering(false);
                    setIsPlaying(false);
                  }
                });
            }
          }
          return;
        }
      }
    }
    // If WebM playback failed (e.g. on iOS Safari / Apple devices), try MP3 version from Cloudinary
    if (!hasFallbackToMp3Ref.current && msg.url && isCloudinaryUrl(msg.url) && /\.webm(\?|$)/i.test(msg.url)) {
      hasFallbackToMp3Ref.current = true;
      if (isPlayingRef.current || pendingAutoPlayRef.current) {
        pendingMp3AutoPlayRef.current = true;
      }
      setHasFallbackToMp3(true);
      return;
    }
    pendingAutoPlayRef.current = false;
    setIsBuffering(false);
    setIsPlaying(false);
    setHasLoadError(true);
  };

  // When MP3 fallback activates once, load and auto-play the MP3 source if user initiated playback
  useEffect(() => {
    if (hasFallbackToMp3 && audioRef.current) {
      if (mp3HandledSyncRef.current) {
        mp3HandledSyncRef.current = false;
        return;
      }
      const shouldAutoPlay = pendingMp3AutoPlayRef.current || isPlayingRef.current || pendingAutoPlayRef.current;
      pendingMp3AutoPlayRef.current = false;
      const attemptId = playAttemptIdRef.current;
      try {
        audioRef.current.load();
        if (shouldAutoPlay) {
          audioRef.current.play().then(() => {
            if (playAttemptIdRef.current !== attemptId) return;
            pendingAutoPlayRef.current = false;
            setIsBuffering(false);
            setIsPlaying(true);
            setHasLoadError(false);
            sendClientDiagnostic('audio_play', {
              messageId: msg.id,
              currentTime: Math.round(audioRef.current?.currentTime || 0),
              duration: Math.round(audioDuration || 0),
              format: 'mp3_fallback',
            });
          }).catch((err) => {
            if (playAttemptIdRef.current !== attemptId) return;
            if (err?.name === 'AbortError') {
              pendingAutoPlayRef.current = false;
              setIsBuffering(false);
              setIsPlaying(false);
              return;
            }
            pendingAutoPlayRef.current = false;
            setIsBuffering(false);
            setIsPlaying(false);
            setHasLoadError(true);
            triggerShake();
          });
        }
      } catch {
        pendingAutoPlayRef.current = false;
        setIsBuffering(false);
        setIsPlaying(false);
        setHasLoadError(true);
        triggerShake();
      }
    }
  }, [hasFallbackToMp3, triggerShake]);

  const togglePlayPause = (e: React.MouseEvent) => {
    if (isSelectModeActive) return;
    e.stopPropagation();

    if (hasLoadError) {
      triggerShake();
      return;
    }

    const audio = audioRef.current;
    if (!audio) return;

    if (isPlaying || isBuffering) {
      playAttemptIdRef.current += 1;
      pendingAutoPlayRef.current = false;
      pendingMp3AutoPlayRef.current = false;
      if (abortRetryCleanupRef.current) {
        abortRetryCleanupRef.current();
        abortRetryCleanupRef.current = null;
      }
      audio.pause();
      setIsPlaying(false);
      setIsBuffering(false);
      audioCoordinator.stop(coordinatorId);
      if (deferredBlobRevokeRef.current) {
        deferredBlobRevokeRef.current = false;
        localBlobUrlRef.current = null;
        setHasRevokedLocalBlob(true);
      }
      sendClientDiagnostic('audio_pause', {
        messageId: msg.id,
        currentTime: Math.round(currentTime),
        duration: Math.round(audioDuration || 0),
      });
    } else {
      if (abortRetryCleanupRef.current) {
        abortRetryCleanupRef.current();
        abortRetryCleanupRef.current = null;
      }

      // Synchronously recover before play() if the local blob URL was already revoked in the background.
      // Doing this synchronously keeps the mobile browser's user-gesture token valid on the first tap.
      if (localBlobUrlRef.current && isBlobUrlRevoked(localBlobUrlRef.current)) {
        localBlobUrlRef.current = null;
        deferredBlobRevokeRef.current = false;
        setHasRevokedLocalBlob(true);
        const remoteSrc = sanitizeMediaUrl(msg.url || '');
        if (remoteSrc && !remoteSrc.startsWith('blob:')) {
          audio.src = remoteSrc;
          try { audio.load(); } catch {}
        }
      } else if (audio.error || (!shouldAttachAudioSrcRef.current && activeSrc)) {
        // Recover cleanly when clearing a prior error OR if Play was tapped before IntersectionObserver ticked.
        if (!shouldAttachAudioSrcRef.current && activeSrc) {
          audio.src = activeSrc;
        }
        try { audio.load(); } catch {}
      }

      audioCoordinator.play(coordinatorId, handleCoordinatorPause, stepAudioSpeed);
      const attemptId = ++playAttemptIdRef.current;
      pendingAutoPlayRef.current = true;

      if (audio.readyState < 3 && (!activeSrc || !activeSrc.startsWith('blob:'))) {
        setIsBuffering(true);
      }

      const attemptPlay = (retriesLeft: number) => {
        if (playAttemptIdRef.current !== attemptId || !audioRef.current) return;
        let playPromise: Promise<void> | undefined;
        try {
          playPromise = audio.play();
        } catch (syncErr: any) {
          playPromise = Promise.reject(syncErr);
        }

        if (playPromise !== undefined) {
          playPromise
            .then(() => {
              if (playAttemptIdRef.current !== attemptId) {
                try { audio.pause(); } catch {}
                return;
              }
              pendingAutoPlayRef.current = false;
              setIsBuffering(false);
              setIsPlaying(true);
              setHasLoadError(false);
              sendClientDiagnostic('audio_play', {
                messageId: msg.id,
                currentTime: Math.round(audio.currentTime),
                duration: Math.round(audioDuration || 0),
              });
            })
            .catch((err) => {
              if (playAttemptIdRef.current !== attemptId) {
                return;
              }
              if (err?.name === 'AbortError') {
                // Retry automatically if AbortError happened during a cold source transition / metadata reset
                if (retriesLeft > 0) {
                  let settled = false;
                  const cleanupWait = () => {
                    audio.removeEventListener('canplay', onReady);
                    audio.removeEventListener('loadedmetadata', onReady);
                  };
                  const runRetry = () => {
                    if (settled || playAttemptIdRef.current !== attemptId) return;
                    settled = true;
                    cleanupWait();
                    abortRetryCleanupRef.current = null;
                    attemptPlay(retriesLeft - 1);
                  };
                  const timer = setTimeout(runRetry, 160);
                  const onReady = () => {
                    clearTimeout(timer);
                    runRetry();
                  };
                  abortRetryCleanupRef.current = () => {
                    settled = true;
                    clearTimeout(timer);
                    cleanupWait();
                  };
                  audio.addEventListener('canplay', onReady, { once: true });
                  audio.addEventListener('loadedmetadata', onReady, { once: true });
                  return;
                }
                pendingAutoPlayRef.current = false;
                setIsBuffering(false);
                setIsPlaying(false);
                return;
              }
              console.warn('Audio playback error:', err);
              if (localBlobUrlRef.current) {
                localBlobUrlRef.current = null;
                deferredBlobRevokeRef.current = false;
                setHasRevokedLocalBlob(true);
                const remoteSrc = sanitizeMediaUrl(msg.url || '');
                if (remoteSrc && !remoteSrc.startsWith('blob:')) {
                  audio.src = remoteSrc;
                  try { audio.load(); } catch {}
                  if (retriesLeft > 0) {
                    attemptPlay(retriesLeft - 1);
                    return;
                  }
                }
              }
              if (msg.url && isCloudinaryUrl(msg.url) && /\.webm(\?|$)/i.test(msg.url)) {
                const mp3Url = sanitizeMediaUrl(msg.url).replace(/\.webm(\?|$)/i, '.mp3$1');
                if (!hasFallbackToMp3Ref.current) {
                  hasFallbackToMp3Ref.current = true;
                  if (mp3Url && retriesLeft > 0) {
                    mp3HandledSyncRef.current = true;
                    audio.src = mp3Url;
                    try { audio.load(); } catch {}
                    setHasFallbackToMp3(true);
                    attemptPlay(retriesLeft - 1);
                    return;
                  }
                  pendingMp3AutoPlayRef.current = true;
                  setHasFallbackToMp3(true);
                  return;
                }
                // handleAudioError already flipped hasFallbackToMp3Ref synchronously in this frame
                // and scheduled MP3 auto-play via pendingMp3AutoPlayRef; avoid prematurely failing here.
                if (pendingMp3AutoPlayRef.current && activeSrc !== mp3Url) {
                  return;
                }
              }
              pendingAutoPlayRef.current = false;
              setIsBuffering(false);
              setIsPlaying(false);
              if (!msg.isUploading && activeSrc) {
                setHasLoadError(true);
                triggerShake();
              }
            });
        } else {
          pendingAutoPlayRef.current = false;
          setIsBuffering(false);
          setIsPlaying(true);
          sendClientDiagnostic('audio_play', {
            messageId: msg.id,
            currentTime: Math.round(audio.currentTime),
            duration: Math.round(audioDuration || 0),
          });
        }
      };

      attemptPlay(2);
    }
  };

  const stepAudioSpeed = useCallback((delta: -1 | 1) => {
    setIsSpeedBouncing(true);
    if (speedTimerRef.current) clearTimeout(speedTimerRef.current);
    speedTimerRef.current = setTimeout(() => {
      setIsSpeedBouncing(false);
      speedTimerRef.current = null;
    }, 260);
    const speeds: (1 | 1.5 | 2)[] = [1, 1.5, 2];
    setPlaybackSpeed((prev) => {
      const currentIndex = speeds.indexOf(prev);
      const nextIndex = Math.max(0, Math.min(speeds.length - 1, currentIndex + delta));
      const nextSpeed = speeds[nextIndex];
      if (audioRef.current) {
        audioRef.current.playbackRate = nextSpeed;
      }
      if (nextSpeed !== prev) {
        sendClientDiagnostic('audio_speed_change', {
          messageId: msg.id,
          speed: nextSpeed,
        });
      }
      return nextSpeed;
    });
  }, [msg.id]);

  const handleSpeedCycle = (e: React.MouseEvent) => {
    if (isSelectModeActive) return;
    e.stopPropagation();
    setIsSpeedBouncing(true);
    if (speedTimerRef.current) clearTimeout(speedTimerRef.current);
    speedTimerRef.current = setTimeout(() => {
      setIsSpeedBouncing(false);
      speedTimerRef.current = null;
    }, 260);
    const speeds: (1 | 1.5 | 2)[] = [1, 1.5, 2];
    const currentIndex = speeds.indexOf(playbackSpeed);
    const nextSpeed = speeds[(currentIndex + 1) % speeds.length];
    setPlaybackSpeed(nextSpeed);
    if (audioRef.current) {
      audioRef.current.playbackRate = nextSpeed;
    }
    sendClientDiagnostic('audio_speed_change', {
      messageId: msg.id,
      speed: nextSpeed,
    });
  };

  const seekToPosition = (clientX: number) => {
    const container = waveformRef.current;
    const audio = audioRef.current;
    if (!container || !audio) return;

    const rect = container.getBoundingClientRect();
    if (!rect.width || rect.width <= 0) return;

    const clickX = Math.max(0, Math.min(rect.width, clientX - rect.left));
    const targetRatio = clickX / rect.width;
    const effectiveDuration = audioDuration || (audio.duration && isFinite(audio.duration) ? audio.duration : 0);
    if (!effectiveDuration || !isFinite(effectiveDuration)) return;

    const newTime = targetRatio * effectiveDuration;
    try {
      audio.currentTime = newTime;
    } catch {}
    setCurrentTime(newTime);
    sendClientDiagnostic(
      'audio_seek',
      { messageId: msg.id, toTime: Math.round(newTime), duration: Math.round(effectiveDuration) },
      { debounceMs: 400, debounceKey: `audio_seek_${msg.id}` }
    );
  };

  const handleWaveformClick = (e: React.MouseEvent) => {
    if (isSelectModeActive || hasLoadError) return;
    e.stopPropagation();
    seekToPosition(e.clientX);
  };

  const pointerCleanupsRef = useRef<(() => void) | null>(null);

  const handleWaveformPointerDown = (e: React.PointerEvent) => {
    if (isSelectModeActive || hasLoadError) return;
    e.preventDefault();
    if (e.pointerType !== 'touch') {
      e.stopPropagation();
    }
    seekToPosition(e.clientX);

    if (pointerCleanupsRef.current) {
      pointerCleanupsRef.current();
    }

    const onPointerMove = (moveEvt: PointerEvent) => {
      seekToPosition(moveEvt.clientX);
    };

    const onPointerUp = () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      pointerCleanupsRef.current = null;
    };

    pointerCleanupsRef.current = onPointerUp;
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
  };

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      playAttemptIdRef.current += 1;
      pendingAutoPlayRef.current = false;
      pendingMp3AutoPlayRef.current = false;
      if (abortRetryCleanupRef.current) {
        abortRetryCleanupRef.current();
        abortRetryCleanupRef.current = null;
      }
      if (seekEndCleanupRef.current) {
        seekEndCleanupRef.current();
        seekEndCleanupRef.current = null;
      }
      if (shakeTimerRef.current) {
        clearTimeout(shakeTimerRef.current);
        shakeTimerRef.current = null;
      }
      if (speedTimerRef.current) {
        clearTimeout(speedTimerRef.current);
        speedTimerRef.current = null;
      }
      if (pointerCleanupsRef.current) {
        pointerCleanupsRef.current();
      }
      if (audioRef.current && !audioRef.current.paused) {
        try { audioRef.current.pause(); } catch {}
      }
      audioCoordinator.stop(coordinatorId);
    };
  }, [coordinatorId]);

  // Calculate playback percentage for dual-color waveform
  const effectiveTotal = audioDuration || (audioRef.current?.duration && isFinite(audioRef.current.duration) ? audioRef.current.duration : 0);
  const progressRatio = effectiveTotal > 0 ? Math.min(1, Math.max(0, currentTime / effectiveTotal)) : 0;
  const activeBarIndex = currentTime > 0 ? Math.floor(progressRatio * waveformBars.length) : -1;

  // Time label: shows elapsed time during playback / seeking, or total duration when idle at 0
  const displayTimer = isPlaying || currentTime > 0
    ? formatAudioDuration(currentTime)
    : formatAudioDuration(effectiveTotal);

  return (
    <PlayerContainer ref={playerContainerRef} $sender={sender} data-sender={sender}>
      <audio
        ref={audioRef}
        src={shouldAttachAudioSrc ? activeSrc : undefined}
        preload={shouldAttachAudioSrc ? (activeSrc && activeSrc.startsWith('blob:') ? 'auto' : 'metadata') : 'none'}
        onLoadedMetadata={handleLoadedMetadata}
        onTimeUpdate={handleTimeUpdate}
        onPlaying={() => {
          pendingAutoPlayRef.current = false;
          setIsBuffering(false);
          setIsPlaying(true);
          setHasLoadError(false);
        }}
        onWaiting={() => {
          if (isPlayingRef.current || pendingAutoPlayRef.current) {
            setIsBuffering(true);
          }
        }}
        onCanPlay={() => setIsBuffering(false)}
        onPause={handleNativePause}
        onEnded={handleEnded}
        onError={handleAudioError}
      />

      <AudioPlayerCard $sender={sender} data-sender={sender} $hasCaption={Boolean(msg.text)}>
        <PlayPauseButton
          type="button"
          $sender={sender}
          data-sender={sender}
          $isPlaying={isPlaying}
          $isBuffering={isBuffering}
          $hasError={hasLoadError}
          $isShaking={isShaking}
          onPointerDown={preserveKeyboardFocus}
          onMouseDown={preserveKeyboardFocus}
          onClick={togglePlayPause}
          title={hasLoadError ? 'Audio unavailable on server' : (isPlaying || isBuffering ? 'Pause' : 'Play voice message')}
          aria-label={hasLoadError ? 'Audio unavailable on server' : (isPlaying || isBuffering ? 'Pause voice message' : 'Play voice message')}
        >
          {hasLoadError ? (
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="10" />
              <line x1="12" y1="8" x2="12" y2="12" />
              <line x1="12" y1="16" x2="12.01" y2="16" />
            </svg>
          ) : isBuffering && !isPlaying ? (
            <svg className="audio-spinner" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
              <circle cx="12" cy="12" r="9" opacity="0.25" />
              <path d="M12 3a9 9 0 0 1 9 9" />
            </svg>
          ) : isPlaying ? (
            <svg viewBox="0 0 24 24" fill="currentColor">
              <rect x="6" y="5" width="4" height="14" rx="1.5" />
              <rect x="14" y="5" width="4" height="14" rx="1.5" />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" fill="currentColor">
              <polygon points="7 4 20 12 7 20 7 4" />
            </svg>
          )}
        </PlayPauseButton>

        <WaveformWrapper>
          {hasLoadError ? (
            <UnavailableTrack $sender={sender} data-sender={sender} title="Audio file unavailable on server">
              <UnavailableBadge $sender={sender} data-sender={sender}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="10" />
                  <line x1="12" y1="8" x2="12" y2="12" />
                  <line x1="12" y1="16" x2="12.01" y2="16" />
                </svg>
                <span>Unavailable</span>
              </UnavailableBadge>
            </UnavailableTrack>
          ) : (
            <WaveformBarsContainer
              ref={waveformRef}
              onClick={handleWaveformClick}
              onPointerDown={handleWaveformPointerDown}
              onMouseDown={preserveKeyboardFocus}
              title="Seek audio position"
              role="slider"
              aria-label="Seek audio position"
              aria-valuemin={0}
              aria-valuemax={effectiveTotal}
              aria-valuenow={currentTime}
              aria-valuetext={displayTimer}
              tabIndex={nonTouchTabIndex(0)}
              data-quote-swipe-ignore="true"
              onKeyDown={(e) => {
                if (isSelectModeActive) return;
                if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
                  e.preventDefault();
                  e.stopPropagation();
                  if (audioRef.current) {
                    const newTime = Math.min(effectiveTotal, currentTime + 5);
                    audioRef.current.currentTime = newTime;
                    setCurrentTime(newTime);
                  }
                } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
                  e.preventDefault();
                  e.stopPropagation();
                  if (audioRef.current) {
                    const newTime = Math.max(0, currentTime - 5);
                    audioRef.current.currentTime = newTime;
                    setCurrentTime(newTime);
                  }
                }
              }}
            >
              {waveformBars.map((heightPct, idx) => (
                <WaveformBar
                  key={idx}
                  $sender={sender}
                  data-sender={sender}
                  $isPlayed={idx <= activeBarIndex}
                  data-played={idx <= activeBarIndex ? 'true' : 'false'}
                  $heightPct={heightPct}
                />
              ))}
            </WaveformBarsContainer>
          )}

          <InfoRow $sender={sender} data-sender={sender}>
            <TimerText $hasError={hasLoadError}>
              {displayTimer}
            </TimerText>

            <RightControls>
              <MicTypeBadge $sender={sender} data-sender={sender} title="Voice message">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" />
                  <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                  <line x1="12" y1="19" x2="12" y2="23" />
                  <line x1="8" y1="23" x2="16" y2="23" />
                </svg>
                {msg.size ? formatMediaSize(msg.size) : null}
              </MicTypeBadge>

              {!hasLoadError && (
                <SpeedButton
                  type="button"
                  $sender={sender}
                  data-sender={sender}
                  $isBouncing={isSpeedBouncing}
                  $isBoosted={playbackSpeed > 1}
                  onPointerDown={preserveKeyboardFocus}
                  onMouseDown={preserveKeyboardFocus}
                  onClick={handleSpeedCycle}
                  title={
                    isNonTouchDevice()
                      ? `Playback speed: ${playbackSpeed}x (Alt+[ or Alt+] to adjust)`
                      : `Playback speed: ${playbackSpeed}x (Click to cycle 1x → 1.5x → 2x)`
                  }
                  aria-label={`Playback speed: ${playbackSpeed}x. Click to cycle speed.`}
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M12 14l3-3" />
                    <path d="M3.34 19a10 10 0 1 1 17.32 0" />
                  </svg>
                  <span>{playbackSpeed}x</span>
                </SpeedButton>
              )}
            </RightControls>
          </InfoRow>
        </WaveformWrapper>
      </AudioPlayerCard>

      {msg.text && (
        <AudioCaptionContainer $sender={sender} data-sender={sender}>
          <MessageText style={{ paddingTop: '0', margin: 0 }}>
            {renderTextWithLinks(msg.text, sender)}
          </MessageText>
        </AudioCaptionContainer>
      )}
    </PlayerContainer>
  );
});
