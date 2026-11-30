import React, { useState, useEffect, useCallback, useRef } from 'react';
import { transferManager, TransferInfo } from '../../TransferManager';
import { MediaDownloadOverlayBtn, MediaGalleryActionBtn, DownloadProgressRing } from '../../ChatStyledComponents';
import { downloadFile, preserveKeyboardFocus, isNonTouchDevice } from '../../utils';
import { DownloadSvg, CancelSvg } from './MediaOverlayPrimitives';

export interface MediaDownloadButtonProps {
  messageId: string;
  url?: string;
  filename?: string;
  isVideo?: boolean;
  onRequestDownload?: (messageId: string, mediaUrl: string, filename: string) => void;
  style?: React.CSSProperties;
  className?: string;
  isGalleryHeader?: boolean;
}

export const MediaDownloadButton: React.FC<MediaDownloadButtonProps> = ({
  messageId,
  url,
  filename,
  isVideo = false,
  onRequestDownload,
  style,
  className,
  isGalleryHeader = false,
}) => {
  const [transferInfo, setTransferInfo] = useState<TransferInfo | undefined>(() =>
    transferManager.getTransfer(messageId)
  );
  const handledPointerDownRef = useRef(false);

  useEffect(() => {
    const unsubscribe = transferManager.subscribe((transfers) => {
      setTransferInfo(transfers.get(messageId));
    });
    return () => {
      unsubscribe();
    };
  }, [messageId]);

  const isDownloading =
    transferInfo?.type === 'download' &&
    (transferInfo.state === 'downloading' || transferInfo.state === 'paused');
  const clampedProgress = Math.max(0, Math.min(1, transferInfo?.progress || 0));
  const fallbackName = filename || (isVideo ? 'video.mp4' : 'media.jpg');

  const handleClick = useCallback(
    (e: React.MouseEvent | React.PointerEvent) => {
      if ('button' in e && e.button !== 0) return;
      e.stopPropagation();
      e.preventDefault();
      if (!url) return;

      if (isDownloading) {
        transferManager.cancelTransfer(messageId);
        return;
      }

      if (onRequestDownload) {
        onRequestDownload(messageId, url, fallbackName);
      } else {
        void downloadFile(url, fallbackName, undefined, undefined, !isVideo);
      }
    },
    [url, isDownloading, messageId, onRequestDownload, fallbackName, isVideo]
  );

  if (!url) return null;

  const BtnComponent = isGalleryHeader ? MediaGalleryActionBtn : MediaDownloadOverlayBtn;

  return (
    <BtnComponent
      type="button"
      style={style}
      className={className}
      data-gallery-download-btn={isGalleryHeader ? 'true' : undefined}
      title={
        isDownloading
          ? 'Tap to cancel download'
          : (isGalleryHeader && isNonTouchDevice() ? 'Download (D)' : 'Download')
      }
      aria-label={isDownloading ? 'Cancel download' : 'Download media'}
      onPointerDown={(e) => {
        if ('button' in e && e.button !== 0) return;
        e.preventDefault();
        handledPointerDownRef.current = true;
        // Prevent click loss during high-frequency re-renders
        handleClick(e);
      }}
      onMouseDown={preserveKeyboardFocus}
      onPointerCancel={() => {
        handledPointerDownRef.current = false;
      }}
      onBlur={() => {
        handledPointerDownRef.current = false;
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          handledPointerDownRef.current = false;
        }
      }}
      onClick={(e) => {
        e.stopPropagation();
        e.preventDefault();
        if (handledPointerDownRef.current) {
          handledPointerDownRef.current = false;
          return;
        }
        handleClick(e);
      }}
    >
      {isDownloading ? (
        <DownloadProgressRing $progress={clampedProgress} $visible={true}>
          <svg className="ring-svg" width="36" height="36" viewBox="0 0 36 36" aria-hidden="true" style={{ width: '100%', height: '100%' }}>
            <circle className="track" cx="18" cy="18" r="15.8" />
            <circle className="progress" cx="18" cy="18" r="15.8" />
          </svg>
          <span className="cancel-icon" style={{ pointerEvents: 'none' }}>
            <CancelSvg />
          </span>
        </DownloadProgressRing>
      ) : (
        <DownloadSvg />
      )}
    </BtnComponent>
  );
};
