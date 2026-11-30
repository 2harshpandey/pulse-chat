import React, { useEffect, useRef } from 'react';
import { PHOTO_LIGHTBOX_MIN_SCALE } from '../../constants';
import { sanitizeMediaUrl, isNonTouchDevice, copyImageToClipboard, isEditableElement } from '../../utils';
import {
  Lightbox,
  LightboxCloseButton,
  LightboxFrame,
  LightboxImage,
  LightboxToolbar,
  LightboxZoomButton,
} from '../../Chat.styles';

export interface LightboxTransform {
  x: number;
  y: number;
  scale: number;
}

export interface LightboxModalProps {
  url: string | null;
  transform: LightboxTransform;
  isInteracting: boolean;
  canZoomIn: boolean;
  canZoomOut: boolean;
  onClose: () => void;
  onZoomIn: (e: React.MouseEvent<HTMLButtonElement>) => void;
  onZoomOut: (e: React.MouseEvent<HTMLButtonElement>) => void;
  onWheel?: (e: React.WheelEvent<HTMLDivElement>) => void;
  onPointerDown?: (e: React.PointerEvent<HTMLDivElement>) => void;
  onPointerMove?: (e: React.PointerEvent<HTMLDivElement>) => void;
  onPointerUp?: (e: React.PointerEvent<HTMLDivElement>) => void;
  onPointerCancel?: (e: React.PointerEvent<HTMLDivElement>) => void;
  onDoubleClick?: (e: React.MouseEvent<HTMLElement>) => void;
  onImageLoad?: (e: React.SyntheticEvent<HTMLImageElement>) => void;
  frameRef?: React.RefObject<HTMLDivElement>;
  imageRef?: React.RefObject<HTMLImageElement>;
}

export const LightboxModal: React.FC<LightboxModalProps> = ({
  url,
  transform,
  isInteracting,
  canZoomIn,
  canZoomOut,
  onClose,
  onZoomIn,
  onZoomOut,
  onWheel,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onDoubleClick,
  onImageLoad,
  frameRef,
  imageRef,
}) => {
  const safeUrl = sanitizeMediaUrl(url);
  const overlayRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!url) return;
    const overlay = overlayRef.current;
    const activeEl = document.activeElement as HTMLElement | null;
    if (activeEl && (!overlay || !overlay.contains(activeEl))) {
      activeEl.blur();
    }
    overlay?.focus({ preventScroll: true });
  }, [url]);

  useEffect(() => {
    if (!url || !isNonTouchDevice()) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      const activeEl = document.activeElement as HTMLElement | null;
      if (activeEl && overlayRef.current?.contains(activeEl) && isEditableElement(activeEl)) return;

      if (e.key === 'Escape') {
        if (document.fullscreenElement || (document as any).webkitFullscreenElement) return;
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key.toLowerCase() === 'f') {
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
      if ((e.key === '+' || e.key === '=') && canZoomIn) {
        e.preventDefault();
        onZoomIn({ stopPropagation: () => {}, preventDefault: () => {} } as React.MouseEvent<HTMLButtonElement>);
        return;
      }
      if (e.key === '-' && canZoomOut) {
        e.preventDefault();
        onZoomOut({ stopPropagation: () => {}, preventDefault: () => {} } as React.MouseEvent<HTMLButtonElement>);
        return;
      }
      if (e.key.toLowerCase() === 'c' && safeUrl) {
        e.preventDefault();
        const isGif = /\.gif(?:$|[?#])/i.test(safeUrl);
        void copyImageToClipboard(safeUrl, undefined, { isGif });
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [url, safeUrl, canZoomIn, canZoomOut, onClose, onZoomIn, onZoomOut]);

  if (!url) return null;

  const isZoomed = transform.scale > PHOTO_LIGHTBOX_MIN_SCALE + 0.001;

  return (
    <Lightbox ref={overlayRef} data-lightbox-overlay="true" tabIndex={-1} style={{ outline: 'none' }} onClick={onClose}>
      <LightboxCloseButton
        type="button"
        aria-label="Close photo viewer"
        title={isNonTouchDevice() ? 'Close (Esc)' : 'Close'}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
      >
        <svg viewBox="0 0 24 24">
          <line x1="6" y1="6" x2="18" y2="18" />
          <line x1="18" y1="6" x2="6" y2="18" />
        </svg>
      </LightboxCloseButton>
      <LightboxFrame
        ref={frameRef}
        $isZoomed={isZoomed}
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={onDoubleClick}
        onWheel={onWheel}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
      >
        <LightboxImage
          ref={imageRef}
          src={sanitizeMediaUrl(url)}
          alt="Photo viewer"
          draggable={false}
          onDragStart={(e) => e.preventDefault()}
          onDoubleClick={onDoubleClick}
          onLoad={onImageLoad}
          $isZoomed={isZoomed}
          $isInteracting={isInteracting}
          style={{
            transform: `translate3d(${transform.x}px, ${transform.y}px, 0) scale(${transform.scale})`,
          }}
        />
        <LightboxToolbar
          data-toolbar="media-zoom-toolbar"
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          onPointerDown={(e) => e.stopPropagation()}
          onPointerUp={(e) => e.stopPropagation()}
        >
          <LightboxZoomButton
            type="button"
            title={isNonTouchDevice() ? 'Zoom out (-)' : 'Zoom out'}
            aria-label="Zoom out"
            disabled={!canZoomOut}
            onClick={onZoomOut}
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
            disabled={!canZoomIn}
            onClick={onZoomIn}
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
      </LightboxFrame>
    </Lightbox>
  );
};
