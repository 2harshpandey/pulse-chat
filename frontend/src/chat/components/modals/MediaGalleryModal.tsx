import React, { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from 'react';
import type { Message, ReactionsPopupData } from '../../types';
import { filterValidReactions } from '../../constants';
import { sanitizeMediaUrl, withCloudinaryTransform, getMediaGatePreviewUrl, isNonTouchDevice, isPhotoOrGif, isGifMessage, copyImageToClipboard, getDeletedForMeIds, normalizeMessageId, isEditableElement, wrapEmojis } from '../../utils';
import { VideoPlayer, controlActiveVideo, seekActiveVideoToPercent, stepActiveVideoVolume, getVideoTimelinePercentFromKey } from '../../VideoPlayer';
import { MediaDownloadButton } from '../message';
import { usePhotoZoom } from '../../hooks/usePhotoZoom';
import { isVideoMedia } from '../../../shared/mediaTypes';
import { LightboxToolbar, LightboxZoomButton } from '../../styles/chat.media.styles';
import {
  MediaGalleryOverlay,
  MediaGalleryHeader,
  MediaGalleryInfo,
  MediaGalleryCounter,
  MediaGalleryMeta,
  MediaGalleryActions,
  MediaGalleryActionBtn,
  MediaGalleryViewport,
  MediaGalleryNavBtn,
  MediaGallerySlide,
  MediaGalleryVideoWrapper,
  MediaGalleryBottom,
  MediaGalleryCaption,
  MediaGalleryThumbsRow,
  MediaGalleryThumb,
} from '../../ChatStyledComponents';

export interface MediaGalleryModalProps {
  isOpen: boolean;
  items: Message[];
  initialIndex?: number;
  autoPlayVideo?: boolean;
  onClose: () => void;
  onRequestDownload?: (messageId: string, mediaUrl: string, filename: string) => void;
  loadedMediaSrcById?: Record<string, string>;
  loadedMediaMessageSet?: Set<string>;
  onRequestMediaLoad?: (messageId: string, mediaUrl?: string, allowCancel?: boolean) => void;
  currentUserId?: string;
  onOpenReactionPicker?: (messageId: string, rect: DOMRect, sender: 'me' | 'other', isAlbum?: boolean) => void;
  onSetReactionsPopup?: (popup: ReactionsPopupData | null) => void;
  allMessages?: Message[];
  onSetReply?: (message: Message) => void;
  onMediaLoadError?: (messageId: string, url?: string) => void;
  onInitiateDelete?: (message: Message) => void;
  onDeleteForMe?: (messageId: string) => void;
  onDeleteForEveryone?: (messageId: string) => void;
  canDeleteForEveryone?: (message: Message) => boolean;
}

export const MediaGalleryModal: React.FC<MediaGalleryModalProps> = React.memo(({
  isOpen,
  items,
  initialIndex = 0,
  autoPlayVideo = true,
  onClose,
  onRequestDownload,
  loadedMediaSrcById,
  loadedMediaMessageSet,
  onRequestMediaLoad,
  currentUserId,
  onOpenReactionPicker,
  onSetReactionsPopup,
  allMessages,
  onSetReply,
  onMediaLoadError,
  onInitiateDelete,
  onDeleteForMe,
  onDeleteForEveryone,
  canDeleteForEveryone,
}) => {
  const [currentIndex, setCurrentIndex] = useState(initialIndex);
  const [touchOffset, setTouchOffset] = useState(0);
  const [isSwiping, setIsSwiping] = useState(false);
  const [photoBox, setPhotoBox] = useState<{ width: number; height: number } | null>(null);
  const [userNavigated, setUserNavigated] = useState(false);

  const zoom = usePhotoZoom();

  const touchStartXRef = useRef(0);
  const touchStartYRef = useRef(0);
  const isHorizontalSwipeRef = useRef<boolean | null>(null);
  const hasSwipedRef = useRef(false);
  const requestedLoadIdsRef = useRef<Set<string>>(new Set());
  // Stable media URL per slide to prevent swapping video source mid-playback
  const activeMediaUrlRef = useRef<{ id: string; url: string } | null>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const thumbsRowRef = useRef<HTMLDivElement>(null);
  const thumbRefs = useRef<Map<number, HTMLDivElement>>(new Map());

  const allMsgMap = useMemo(() => {
    const map = new Map<string, Message>();
    if (!allMessages || allMessages.length === 0) return map;
    allMessages.forEach((m) => {
      const mId = normalizeMessageId(m.id);
      const mMongoId = (m as any)._id ? normalizeMessageId((m as any)._id) : '';
      const mTempId = (m as any).clientTempId ? normalizeMessageId((m as any).clientTempId) : '';
      if (mId) map.set(mId, m);
      if (mMongoId) map.set(mMongoId, m);
      if (mTempId) map.set(mTempId, m);
    });
    return map;
  }, [allMessages]);

  const activeItems = useMemo(() => {
    const deletedForMeSet = new Set(currentUserId ? getDeletedForMeIds(currentUserId) : []);
    const isNotDeletedForMe = (m: Message) => {
      if (m.id && deletedForMeSet.has(m.id)) return false;
      if ((m as any)._id && deletedForMeSet.has((m as any)._id)) return false;
      return true;
    };
    if (allMsgMap.size === 0) {
      return items.filter((m) => !m.isDeleted && isNotDeletedForMe(m));
    }
    return items.filter((item) => {
      if (!isNotDeletedForMe(item)) return false;
      const itemId = normalizeMessageId(item.id);
      const itemMongoId = (item as any)._id ? normalizeMessageId((item as any)._id) : '';
      const itemTempId = (item as any).clientTempId ? normalizeMessageId((item as any).clientTempId) : '';
      const live =
        (itemId ? allMsgMap.get(itemId) : undefined) ||
        (itemMongoId ? allMsgMap.get(itemMongoId) : undefined) ||
        (itemTempId ? allMsgMap.get(itemTempId) : undefined);
      if (live) {
        return !live.isDeleted;
      }
      return !item.isDeleted;
    });
  }, [items, allMsgMap, currentUserId]);

  useEffect(() => {
    if (isOpen && activeItems.length === 0) {
      onClose();
    }
  }, [isOpen, activeItems.length, onClose]);

  useEffect(() => {
    if (isOpen && activeItems.length > 0 && currentIndex >= activeItems.length) {
      setCurrentIndex(activeItems.length - 1);
    }
  }, [isOpen, activeItems.length, currentIndex]);

  useLayoutEffect(() => {
    if (!isOpen) {
      activeMediaUrlRef.current = null;
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) {
      activeMediaUrlRef.current = null;
    }
    zoom.resetZoom();
  }, [currentIndex, isOpen, zoom.resetZoom]);

  // Synchronously align currentIndex before DOM commit when opening so slide 0 never flashes first
  const [prevSyncState, setPrevSyncState] = useState({ isOpen, initialIndex });
  if (isOpen !== prevSyncState.isOpen || (isOpen && initialIndex !== prevSyncState.initialIndex)) {
    setPrevSyncState({ isOpen, initialIndex });
    if (isOpen) {
      const len = activeItems.length > 0 ? activeItems.length : items.length;
      const clamped = Math.max(0, Math.min(initialIndex, Math.max(0, len - 1)));
      setCurrentIndex(clamped);
      setTouchOffset(0);
      setIsSwiping(false);
      setUserNavigated(false);
    }
  }

  const centerActiveThumb = useCallback((behavior: ScrollBehavior = 'smooth') => {
    const container = thumbsRowRef.current;
    const activeEl = thumbRefs.current.get(currentIndex);
    if (!container || !activeEl) return;

    const containerRect = container.getBoundingClientRect();
    const activeRect = activeEl.getBoundingClientRect();
    if (containerRect.width <= 0) return;

    const activeCenter = activeRect.left + activeRect.width / 2;
    const containerCenter = containerRect.left + containerRect.width / 2;
    const delta = activeCenter - containerCenter;

    container.scrollTo({
      left: Math.max(0, container.scrollLeft + delta),
      behavior,
    });
  }, [currentIndex]);

  // Center active thumbnail synchronously before paint on open (zero post-open jump) and smoothly on navigation
  useLayoutEffect(() => {
    if (!isOpen) return;

    if (!userNavigated) {
      centerActiveThumb('auto');
      return;
    }

    const rafId = requestAnimationFrame(() => {
      centerActiveThumb('smooth');
    });

    return () => {
      cancelAnimationFrame(rafId);
    };
  }, [currentIndex, isOpen, activeItems.length, userNavigated, centerActiveThumb]);

  useEffect(() => {
    if (!isOpen) return;
    const handleResize = () => centerActiveThumb('auto');
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [isOpen, centerActiveThumb]);

  const rawItem = activeItems[currentIndex] || activeItems[0] || items[currentIndex] || items[0];
  const currentItem = useMemo(() => {
    if (!rawItem || allMsgMap.size === 0) return rawItem;
    const rId = normalizeMessageId(rawItem.id);
    const rMongoId = (rawItem as any)._id ? normalizeMessageId((rawItem as any)._id) : '';
    const rTempId = (rawItem as any).clientTempId ? normalizeMessageId((rawItem as any).clientTempId) : '';
    return (
      (rId ? allMsgMap.get(rId) : undefined) ||
      (rMongoId ? allMsgMap.get(rMongoId) : undefined) ||
      (rTempId ? allMsgMap.get(rTempId) : undefined) ||
      rawItem
    );
  }, [rawItem, allMsgMap]);

  const isVideo = Boolean(currentItem) && isVideoMedia(currentItem);

  // If opening or navigating to an item that is not yet loaded, auto-load it in fullscreen (exactly once)
  useEffect(() => {
    if (!isOpen || !currentItem?.id || !currentItem?.url) return;
    if (currentUserId && currentItem.userId === currentUserId) return;
    if (requestedLoadIdsRef.current.has(currentItem.id)) return;
    if (loadedMediaMessageSet && !loadedMediaMessageSet.has(currentItem.id)) {
      requestedLoadIdsRef.current.add(currentItem.id);
      onRequestMediaLoad?.(currentItem.id, currentItem.url, false);
    }
  }, [isOpen, currentIndex, currentItem?.id, currentItem?.url, currentItem?.userId, currentUserId, loadedMediaMessageSet, onRequestMediaLoad]);

  // Track rendered photo dimensions so reaction badge pins to the actual photo corner
  useEffect(() => {
    if (isVideo) {
      setPhotoBox(null);
      return;
    }
    const img = zoom.imageRef.current;
    if (!img) return;

    const updateBox = () => {
      const w = img.clientWidth || img.offsetWidth;
      const h = img.clientHeight || img.offsetHeight;
      if (w > 0 && h > 0) {
        setPhotoBox((prev) => (prev && prev.width === w && prev.height === h ? prev : { width: w, height: h }));
      }
    };

    updateBox();

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(updateBox);
      ro.observe(img);
    }
    window.addEventListener('resize', updateBox);
    return () => {
      if (ro) ro.disconnect();
      window.removeEventListener('resize', updateBox);
    };
  }, [isOpen, currentIndex, currentItem?.id, isVideo]);

  const goToPrev = useCallback(() => {
    setUserNavigated(true);
    setCurrentIndex((prev) => Math.max(0, prev - 1));
  }, []);

  const goToNext = useCallback(() => {
    setUserNavigated(true);
    setCurrentIndex((prev) => Math.min(activeItems.length - 1, prev + 1));
  }, [activeItems.length]);

  // Focus the modal overlay when opened so background composer focus never blocks viewer shortcuts
  useEffect(() => {
    if (!isOpen) return;
    const overlay = overlayRef.current;
    const activeEl = document.activeElement as HTMLElement | null;
    if (activeEl && (!overlay || !overlay.contains(activeEl))) {
      activeEl.blur();
    }
    overlay?.focus({ preventScroll: true });
  }, [isOpen]);

  // Keyboard navigation & full-screen media viewer shortcuts
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      const activeEl = document.activeElement as HTMLElement | null;
      if (activeEl && overlayRef.current?.contains(activeEl) && isEditableElement(activeEl)) return;

      if (e.key === 'Escape') {
        if (document.fullscreenElement) return;
        e.preventDefault();
        onClose();
        return;
      }

      const nonTouch = isNonTouchDevice();

      // Up/Down arrow: volume step (±10%) for active video in gallery viewer (desktop only)
      if (nonTouch && isVideo && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault();
        e.stopPropagation();
        stepActiveVideoVolume(e.key === 'ArrowUp' ? 0.1 : -0.1);
        return;
      }

      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (e.shiftKey || !isVideo || !nonTouch) {
          goToPrev();
        } else {
          controlActiveVideo('seekBack');
        }
        return;
      }

      if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (e.shiftKey || !isVideo || !nonTouch) {
          goToNext();
        } else {
          controlActiveVideo('seekForward');
        }
        return;
      }

      if (!nonTouch || !currentItem) return;

      const lowerKey = e.key.toLowerCase();

      // Video playback shortcuts inside full-screen viewer
      if (isVideo) {
        if (lowerKey === 'p' || e.key === ' ' || e.code === 'Space') {
          e.preventDefault();
          e.stopPropagation();
          controlActiveVideo('playPause');
          return;
        }
        if (lowerKey === 'm') {
          e.preventDefault();
          e.stopPropagation();
          controlActiveVideo('mute');
          return;
        }
        if (lowerKey === 'f') {
          e.preventDefault();
          e.stopPropagation();
          controlActiveVideo('fullscreen');
          return;
        }
        if (lowerKey === 'l') {
          e.preventDefault();
          e.stopPropagation();
          controlActiveVideo('loop');
          return;
        }
        if (lowerKey === 'i') {
          e.preventDefault();
          e.stopPropagation();
          controlActiveVideo('pip');
          return;
        }
        const timelinePercent = getVideoTimelinePercentFromKey(e);
        if (timelinePercent !== null) {
          e.preventDefault();
          e.stopPropagation();
          seekActiveVideoToPercent(timelinePercent);
          return;
        }
      } else {
        if (e.key === ' ' || e.code === 'Space') {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        // Photo / GIF fullscreen, zoom & copy shortcuts
        if (lowerKey === 'f') {
          e.preventDefault();
          const fsEl = document.fullscreenElement || (document as any).webkitFullscreenElement;
          if (!fsEl) {
            const target = overlayRef.current;
            (target?.requestFullscreen?.() || (target as any)?.webkitRequestFullscreen?.())?.catch?.(() => {});
          } else {
            (document.exitFullscreen?.() || (document as any).webkitExitFullscreen?.())?.catch?.(() => {});
          }
          return;
        }
        if (e.key === '+' || e.key === '=') {
          if (zoom.canZoomIn) {
            e.preventDefault();
            zoom.handleZoomIn({ stopPropagation: () => {}, preventDefault: () => {} } as React.MouseEvent<HTMLButtonElement>);
          }
          return;
        }
        if (e.key === '-') {
          if (zoom.canZoomOut) {
            e.preventDefault();
            zoom.handleZoomOut({ stopPropagation: () => {}, preventDefault: () => {} } as React.MouseEvent<HTMLButtonElement>);
          }
          return;
        }
        if (lowerKey === 'c' && isPhotoOrGif(currentItem)) {
          const copyUrl = sanitizeMediaUrl(
            (loadedMediaSrcById && loadedMediaSrcById[currentItem.id]) || currentItem.url
          );
          if (copyUrl) {
            e.preventDefault();
            void copyImageToClipboard(copyUrl, undefined, { isGif: isGifMessage(currentItem) });
          }
          return;
        }
      }

      // Full-screen viewer action shortcuts (Reply, Download, Delete; explicitly NOT reactions)
      if (lowerKey === 'r' && onSetReply) {
        e.preventDefault();
        if (document.fullscreenElement || (document as any).webkitFullscreenElement) {
          void (document.exitFullscreen?.() || (document as any).webkitExitFullscreen?.())?.catch?.(() => {});
        }
        onSetReply(currentItem);
        onClose();
        return;
      }
      if (lowerKey === 'd') {
        e.preventDefault();
        const dlBtn = document.querySelector('[data-gallery-download-btn="true"]') as HTMLButtonElement | null;
        dlBtn?.click();
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (e.shiftKey) {
          if (e.key === 'Delete' && onDeleteForEveryone && canDeleteForEveryone?.(currentItem)) {
            e.preventDefault();
            if (activeItems.length <= 1 && (document.fullscreenElement || (document as any).webkitFullscreenElement)) {
              void (document.exitFullscreen?.() || (document as any).webkitExitFullscreen?.())?.catch?.(() => {});
            }
            onDeleteForEveryone(currentItem.id);
            if (activeItems.length <= 1) onClose();
          }
          return;
        }
        if (onDeleteForMe) {
          e.preventDefault();
          if (activeItems.length <= 1 && (document.fullscreenElement || (document as any).webkitFullscreenElement)) {
            void (document.exitFullscreen?.() || (document as any).webkitExitFullscreen?.())?.catch?.(() => {});
          }
          onDeleteForMe(currentItem.id);
          if (activeItems.length <= 1) onClose();
        } else if (onInitiateDelete) {
          e.preventDefault();
          onInitiateDelete(currentItem);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [
    isOpen,
    isVideo,
    currentItem,
    loadedMediaSrcById,
    activeItems.length,
    goToPrev,
    goToNext,
    onClose,
    onSetReply,
    onDeleteForMe,
    onDeleteForEveryone,
    canDeleteForEveryone,
    onInitiateDelete,
    zoom,
  ]);

  // Touch gesture handling for smooth swiping between multi-item gallery slides
  const handleTouchStart = (e: React.TouchEvent) => {
    if (zoom.isZoomed || activeItems.length <= 1) return;
    if (e.touches.length !== 1) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('[data-cvp-controls], [data-cvp-timeline]')) return;
    touchStartXRef.current = e.touches[0].clientX;
    touchStartYRef.current = e.touches[0].clientY;
    isHorizontalSwipeRef.current = null;
    hasSwipedRef.current = false;
    setIsSwiping(true);
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (zoom.isZoomed) return;
    if (!isSwiping || e.touches.length !== 1) return;
    const currentX = e.touches[0].clientX;
    const currentY = e.touches[0].clientY;
    const deltaX = currentX - touchStartXRef.current;
    const deltaY = currentY - touchStartYRef.current;

    if (Math.abs(deltaX) > 8 || Math.abs(deltaY) > 8) {
      hasSwipedRef.current = true;
      if (isHorizontalSwipeRef.current === null) {
        isHorizontalSwipeRef.current = Math.abs(deltaX) > Math.abs(deltaY);
      }
    }

    if (isHorizontalSwipeRef.current) {
      // Elastic resistance at boundaries
      let offset = deltaX;
      if ((currentIndex === 0 && deltaX > 0) || (currentIndex === activeItems.length - 1 && deltaX < 0)) {
        offset = deltaX * 0.3;
      }
      setTouchOffset(offset);
    }
  };

  const handleTouchEnd = () => {
    if (!isSwiping) return;
    setIsSwiping(false);

    if (isHorizontalSwipeRef.current) {
      const threshold = 50;
      if (touchOffset > threshold && currentIndex > 0) {
        goToPrev();
      } else if (touchOffset < -threshold && currentIndex < activeItems.length - 1) {
        goToNext();
      }
    }

    setTouchOffset(0);
    isHorizontalSwipeRef.current = null;
    setTimeout(() => {
      hasSwipedRef.current = false;
    }, 150);
  };

  if (!isOpen || activeItems.length === 0 || !currentItem) return null;

  // Stable media URL per slide to prevent swapping video source mid-playback
  let currentSlideUrl = (loadedMediaSrcById && currentItem.id && loadedMediaSrcById[currentItem.id]) || currentItem.url || '';
  if (isVideo) {
    if (!activeMediaUrlRef.current || activeMediaUrlRef.current.id !== currentItem.id) {
      activeMediaUrlRef.current = {
        id: currentItem.id,
        url: currentSlideUrl,
      };
    }
    currentSlideUrl = activeMediaUrlRef.current.url;
  }
  const safeUrl = sanitizeMediaUrl(currentSlideUrl);

  const itemDate = currentItem.timestamp || (currentItem as any).createdAt;
  const formattedTime = itemDate
    ? new Date(itemDate).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : '';

  const renderReactionBadge = (isPhoto: boolean = false) => {
    if (!currentItem) return null;
    const valid = filterValidReactions(currentItem.reactions);
    const itemReactions: Record<string, { userId: string; username: string }[]> = {};
    for (const [emoji, users] of Object.entries(valid)) {
      const itemUsers = users.filter((u: any) => !u.isAlbum);
      if (itemUsers.length > 0) {
        itemReactions[emoji] = itemUsers;
      }
    }
    const totalReactions = Object.values(itemReactions).flat().length;
    const uniqueEmojis = Object.keys(itemReactions);
    if (totalReactions === 0) return null;

    const isVisible = !isPhoto || !zoom.isZoomed;

    const bottomPos = isPhoto
      ? photoBox
        ? `max(8px, calc(50% - ${photoBox.height / 2}px - 14px))`
        : '16px'
      : '-14px';
    const rightPos = isPhoto
      ? photoBox
        ? `max(8px, calc(50% - ${photoBox.width / 2}px - 10px))`
        : '16px'
      : '-10px';

    return (
      <div
        style={{
          position: 'absolute',
          bottom: bottomPos,
          right: rightPos,
          zIndex: 26,
          display: 'flex',
          alignItems: 'center',
          gap: '5px',
          background: 'rgba(15, 23, 42, 0.94)',
          border: '1px solid rgba(255, 255, 255, 0.18)',
          borderRadius: '999px',
          padding: '4px 10px 4px 8px',
          boxShadow: '0 4px 14px rgba(0, 0, 0, 0.5)',
          cursor: isVisible ? 'pointer' : 'default',
          userSelect: 'none',
          touchAction: 'manipulation',
          opacity: isVisible ? 1 : 0,
          visibility: isVisible ? 'visible' : 'hidden',
          transform: isVisible ? 'scale(1)' : 'scale(0.9)',
          pointerEvents: isVisible ? 'auto' : 'none',
          transition: 'opacity 0.1s ease, transform 0.1s ease',
        }}
        onPointerDown={(e) => {
          e.stopPropagation();
        }}
        onClick={(e) => {
          e.stopPropagation();
          onSetReactionsPopup?.({
            messageId: currentItem.id,
            reactions: itemReactions,
            rect: e.currentTarget.getBoundingClientRect(),
          });
        }}
        title="View reactions on this media"
      >
        {uniqueEmojis.slice(0, 3).map((emoji) => (
          <span key={emoji} style={{ fontSize: '18px', lineHeight: 1 }}>
            {emoji}
          </span>
        ))}
        {totalReactions > 1 && (
          <span style={{ fontSize: '0.825rem', fontWeight: 700, color: '#f8fafc', marginLeft: '3px' }}>
            {totalReactions}
          </span>
        )}
      </div>
    );
  };

  return (
    <MediaGalleryOverlay
      ref={overlayRef}
      data-media-gallery-overlay="true"
      tabIndex={-1}
      style={{ outline: 'none' }}
      role="dialog"
      aria-modal="true"
      aria-label="Media gallery"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {/* Top Header Bar */}
      <MediaGalleryHeader>
        <MediaGalleryInfo>
          {activeItems.length > 1 && (
            <MediaGalleryCounter>
              {currentIndex + 1} / {activeItems.length}
            </MediaGalleryCounter>
          )}
          {currentItem.username && (
            <MediaGalleryMeta>
              {currentItem.username} {formattedTime ? `• ${formattedTime}` : ''}
            </MediaGalleryMeta>
          )}
        </MediaGalleryInfo>

        <MediaGalleryActions>
          {onSetReply && (
            <MediaGalleryActionBtn
              type="button"
              title={isNonTouchDevice() ? 'Reply to message (R)' : 'Reply to message'}
              aria-label="Reply to message"
              onClick={(e) => {
                e.stopPropagation();
                onSetReply(currentItem);
                onClose();
              }}
            >
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="9 17 4 12 9 7" />
                <path d="M20 18v-2a4 4 0 0 0-4-4H4" />
              </svg>
            </MediaGalleryActionBtn>
          )}

          {onOpenReactionPicker && (
            <MediaGalleryActionBtn
              type="button"
              title="React to message"
              aria-label="React to message"
              data-reaction-btn="true"
              onClick={(e) => {
                e.stopPropagation();
                const rect = e.currentTarget.getBoundingClientRect();
                onOpenReactionPicker(
                  currentItem.id,
                  rect,
                  currentItem.userId === currentUserId ? 'me' : 'other'
                );
              }}
            >
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="10" />
                <path d="M8 14s1.5 2 4 2 4-2 4-2" />
                <line x1="9" y1="9" x2="9.01" y2="9" strokeWidth="2.5" />
                <line x1="15" y1="9" x2="15.01" y2="9" strokeWidth="2.5" />
              </svg>
            </MediaGalleryActionBtn>
          )}

          {/* Copy Image / GIF Button: only for photos and GIFs, and strictly on non-touch devices (laptops/PCs) */}
          {isPhotoOrGif(currentItem) && isNonTouchDevice() && Boolean(safeUrl) && (() => {
            const isGif = isGifMessage(currentItem);
            const copyLabel = isGif ? 'Copy GIF' : 'Copy image';
            return (
              <MediaGalleryActionBtn
                type="button"
                title={isNonTouchDevice() ? `${copyLabel} (C)` : copyLabel}
                aria-label={copyLabel}
                data-testid="gallery-copy-image-btn"
                onClick={async (e) => {
                  e.stopPropagation();
                  if (safeUrl) {
                    await copyImageToClipboard(safeUrl, undefined, { isGif });
                  }
                }}
              >
                <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                  <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                </svg>
              </MediaGalleryActionBtn>
            );
          })()}

          <MediaDownloadButton
            messageId={currentItem.id}
            url={safeUrl}
            filename={currentItem.originalName}
            isVideo={isVideo}
            onRequestDownload={onRequestDownload}
            isGalleryHeader={true}
          />

          {onInitiateDelete && (
            <MediaGalleryActionBtn
              type="button"
              title={isNonTouchDevice() ? 'Delete media (Del or Shift+Del)' : 'Delete media'}
              aria-label="Delete media"
              onClick={(e) => {
                e.stopPropagation();
                onInitiateDelete(currentItem);
              }}
            >
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="3 6 5 6 21 6" />
                <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                <line x1="10" y1="11" x2="10" y2="17" />
                <line x1="14" y1="11" x2="14" y2="17" />
              </svg>
            </MediaGalleryActionBtn>
          )}

          <MediaGalleryActionBtn
            type="button"
            title="Close viewer (Esc)"
            aria-label="Close viewer"
            onClick={onClose}
          >
            <svg viewBox="0 0 24 24">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </MediaGalleryActionBtn>
        </MediaGalleryActions>
      </MediaGalleryHeader>

      {/* Main Viewport with Navigation Buttons and Media Slide */}
      <MediaGalleryViewport
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchEnd}
        onClick={(e) => {
          if (e.target === e.currentTarget && !hasSwipedRef.current && !zoom.isZoomed) onClose();
        }}
      >
        {/* Previous Button (Shown on non-touch devices) */}
        {currentIndex > 0 && (
          <MediaGalleryNavBtn
            $direction="left"
            type="button"
            aria-label="Previous item"
            title={
              isNonTouchDevice()
                ? (isVideo ? 'Previous (Shift+←)' : 'Previous (←)')
                : 'Previous (Left arrow)'
            }
            onClick={(e) => {
              e.stopPropagation();
              goToPrev();
            }}
          >
            <svg viewBox="0 0 24 24">
              <polyline points="15 18 9 12 15 6" />
            </svg>
          </MediaGalleryNavBtn>
        )}

        {/* Current Media Slide */}
        <MediaGallerySlide
          style={{
            transform: `translate3d(${touchOffset}px, 0, 0)`,
            transition: isSwiping ? 'none' : 'transform 0.28s cubic-bezier(0.16, 1, 0.3, 1)',
          }}
          onClick={(e) => {
            if (e.target === e.currentTarget && !hasSwipedRef.current && !zoom.isZoomed) onClose();
          }}
        >
          {isVideo ? (
            <MediaGalleryVideoWrapper
              key={currentItem.id || safeUrl}
              onClick={(e) => e.stopPropagation()}
            >
              <VideoPlayer
                src={safeUrl}
                fallbackUrl={sanitizeMediaUrl(currentItem.url) || undefined}
                autoPlay={userNavigated ? true : (autoPlayVideo ?? true)}
                isGalleryMode={true}
                timestamp={currentItem.timestamp || (currentItem as any).createdAt}
              />
              {renderReactionBadge(false)}
            </MediaGalleryVideoWrapper>
          ) : (
            <div
              ref={zoom.frameRef as any}
              style={{
                position: 'relative',
                width: '100%',
                height: '100%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                overflow: 'hidden',
                touchAction: 'none',
                userSelect: 'none',
                WebkitUserSelect: 'none',
              }}
              onWheel={zoom.handleWheel}
              onPointerDown={zoom.handlePointerDown}
              onPointerMove={zoom.handlePointerMove}
              onPointerUp={zoom.handlePointerUp}
              onPointerCancel={zoom.handlePointerCancel}
              onDoubleClick={zoom.handleDoubleClick}
              onClick={(e) => {
                if (e.target === e.currentTarget && !hasSwipedRef.current && !zoom.isZoomed) {
                  onClose();
                }
              }}
            >
              <img
                ref={zoom.imageRef as any}
                key={currentItem.id || safeUrl}
                src={safeUrl}
                alt={currentItem.originalName || 'Photo'}
                draggable={false}
                decoding="async"
                onLoad={(e) => {
                  zoom.handleImageLoad(e);
                  const img = e.currentTarget;
                  if (img.clientWidth > 0 && img.clientHeight > 0) {
                    setPhotoBox((prev) =>
                      prev && prev.width === img.clientWidth && prev.height === img.clientHeight
                        ? prev
                        : { width: img.clientWidth, height: img.clientHeight }
                    );
                  }
                }}
                onError={(e) => {
                  const fallback = sanitizeMediaUrl(currentItem.url);
                  const img = e.currentTarget;
                  if (fallback && img.src !== fallback) {
                    img.src = fallback;
                  }
                  onMediaLoadError?.(currentItem.id, currentItem.url);
                }}
                onClick={(e) => e.stopPropagation()}
                onDoubleClick={zoom.handleDoubleClick}
                onContextMenu={(e) => e.preventDefault()}
                onDragStart={(e) => e.preventDefault()}
                style={{
                  maxWidth: '90vw',
                  maxHeight: '72vh',
                  objectFit: 'contain',
                  borderRadius: '8px',
                  boxShadow: '0 10px 40px rgba(0, 0, 0, 0.6)',
                  outline: 'none',
                  transformOrigin: 'center center',
                  willChange: 'transform',
                  transition: zoom.isInteracting ? 'none' : 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1)',
                  cursor: zoom.isZoomed ? 'move' : 'default',
                  transform: `translate3d(${zoom.transform.x}px, ${zoom.transform.y}px, 0) scale(${zoom.transform.scale})`,
                }}
              />
              {renderReactionBadge(true)}

              <LightboxToolbar
                data-toolbar="media-zoom-toolbar"
                onClick={(e) => e.stopPropagation()}
                onDoubleClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                }}
                onPointerDown={(e) => e.stopPropagation()}
                onPointerUp={(e) => e.stopPropagation()}
                style={{
                  top: '16px',
                  right: '16px',
                }}
              >
                <LightboxZoomButton
                  type="button"
                  title={isNonTouchDevice() ? 'Zoom out (-)' : 'Zoom out'}
                  aria-label="Zoom out"
                  disabled={!zoom.canZoomOut}
                  onClick={zoom.handleZoomOut}
                  onDoubleClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                  onPointerDown={(e) => e.stopPropagation()}
                  onPointerUp={(e) => e.stopPropagation()}
                >
                  <svg viewBox="0 0 24 24">
                    <line x1="5" y1="12" x2="19" y2="12" />
                  </svg>
                </LightboxZoomButton>
                <LightboxZoomButton
                  type="button"
                  title={isNonTouchDevice() ? 'Zoom in (+)' : 'Zoom in'}
                  aria-label="Zoom in"
                  disabled={!zoom.canZoomIn}
                  onClick={zoom.handleZoomIn}
                  onDoubleClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                  onPointerDown={(e) => e.stopPropagation()}
                  onPointerUp={(e) => e.stopPropagation()}
                >
                  <svg viewBox="0 0 24 24">
                    <line x1="12" y1="5" x2="12" y2="19" />
                    <line x1="5" y1="12" x2="19" y2="12" />
                  </svg>
                </LightboxZoomButton>
              </LightboxToolbar>
            </div>
          )}
        </MediaGallerySlide>

        {/* Next Button (Shown on non-touch devices) */}
        {currentIndex < activeItems.length - 1 && (
          <MediaGalleryNavBtn
            $direction="right"
            type="button"
            aria-label="Next item"
            title={
              isNonTouchDevice()
                ? (isVideo ? 'Next (Shift+→)' : 'Next (→)')
                : 'Next (Right arrow)'
            }
            onClick={(e) => {
              e.stopPropagation();
              goToNext();
            }}
          >
            <svg viewBox="0 0 24 24">
              <polyline points="9 18 15 12 9 6" />
            </svg>
          </MediaGalleryNavBtn>
        )}
      </MediaGalleryViewport>

      {/* Bottom Thumbnail Strip and Caption */}
      {(Boolean(currentItem.text) || activeItems.length > 1) && (
        <MediaGalleryBottom
          onClick={(e) => {
            if (e.target === e.currentTarget) onClose();
          }}
        >
          {currentItem.text && (
            <MediaGalleryCaption>{wrapEmojis(currentItem.text)}</MediaGalleryCaption>
          )}

          {activeItems.length > 1 && (
            <MediaGalleryThumbsRow ref={thumbsRowRef}>
              {activeItems.map((item, idx) => {
                const itemIsVideo = isVideoMedia(item);
                const isLoaded = Boolean(
                  (currentUserId && item.userId === currentUserId) ||
                  (loadedMediaMessageSet && loadedMediaMessageSet.has(item.id)) ||
                  (loadedMediaSrcById && loadedMediaSrcById[item.id])
                );

                // Use lightweight static image poster from Cloudinary (~800 bytes)
                // to prevent mounting heavy <video> elements that preload video streams
                const videoPoster = itemIsVideo
                  ? withCloudinaryTransform(item.url || '', 'so_0,f_jpg,q_35,w_96,h_96,c_fill')
                  : '';

                const imageThumb = !itemIsVideo
                  ? (loadedMediaSrcById && loadedMediaSrcById[item.id]) ||
                    withCloudinaryTransform(item.url || '', 'f_auto,q_35,w_96,h_96,c_fill') ||
                    getMediaGatePreviewUrl('image', item.url) ||
                    item.url
                  : '';

                const thumbUrl = sanitizeMediaUrl(itemIsVideo ? (videoPoster || item.url) : imageThumb);

                return (
                  <MediaGalleryThumb
                    key={item.id || idx}
                    ref={(el) => {
                      if (el) {
                        thumbRefs.current.set(idx, el);
                      } else {
                        thumbRefs.current.delete(idx);
                      }
                    }}
                    $active={idx === currentIndex}
                    onClick={() => {
                      setUserNavigated(true);
                      setCurrentIndex(idx);
                    }}
                    title={`View item ${idx + 1}`}
                  >
                    {itemIsVideo ? (
                      <>
                        {videoPoster ? (
                          <img
                            src={thumbUrl}
                            alt=""
                            loading="lazy"
                            decoding="async"
                            style={{
                              width: '100%',
                              height: '100%',
                              objectFit: 'cover',
                              opacity: isLoaded ? 1 : 0.72,
                            }}
                          />
                        ) : (
                          <video
                            src={thumbUrl}
                            preload="none"
                            muted
                            playsInline
                          />
                        )}
                        <div
                          style={{
                            position: 'absolute',
                            inset: 0,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            background: 'rgba(0,0,0,0.3)',
                          }}
                        >
                          <svg width="12" height="12" viewBox="0 0 24 24" fill="white">
                            <polygon points="8 5 19 12 8 19" />
                          </svg>
                        </div>
                      </>
                    ) : (
                      <img
                        src={thumbUrl}
                        alt=""
                        loading="lazy"
                        decoding="async"
                        onError={(e) => {
                          const fallback = sanitizeMediaUrl(item.url);
                          const img = e.currentTarget;
                          if (fallback && img.src !== fallback) {
                            img.src = fallback;
                          }
                          onMediaLoadError?.(item.id, item.url);
                        }}
                        style={{
                          width: '100%',
                          height: '100%',
                          objectFit: 'cover',
                          opacity: isLoaded ? 1 : 0.72,
                        }}
                      />
                    )}
                  </MediaGalleryThumb>
                );
              })}
            </MediaGalleryThumbsRow>
          )}
        </MediaGalleryBottom>
      )}
    </MediaGalleryOverlay>
  );
});
