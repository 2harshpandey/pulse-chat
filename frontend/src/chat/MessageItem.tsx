import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import type { Message, MessageItemProps } from './types';
import { filterValidReactions } from './constants';
import { isAudioMedia, isVideoMedia, isImageMedia } from '../shared/mediaTypes';
import {
  getMessageElementId, getQuotedPreviewThumbUrl,
  sanitizeMediaUrl,
  inferredContentLengthByUrlCache,
  setInferredContentLengthCache,
  buildDownloadProxyUrl, normalizeMessageId,
  downloadFile,
  canEditMessage,
  getSessionToken,
  getStoredValue,
} from './utils';
import { observeViewportVisibility } from './utils/viewportObserver';
import {
  MessageRow, MessageBubble, Username, FooterContainer, Timestamp,
  SelectCheckboxContainer, Checkbox,
  MessageText, MessagePinIconWrapper
} from './ChatStyledComponents';
import { renderMessageContent, detectFirstUrl } from './renderMessage';
import { LinkPreview } from './LinkPreview';
import { transferManager, TransferInfo } from './TransferManager';
import {
  MessageQuotedPreview,
  MessageActionMenuPortal,
  MessageReactions,
  MessageDesktopActions,
  useMessageGestures
} from './components/message';

export const MessageItem = React.memo(({
  msg,
  isLastMessage,
  scrollToBottom,
  isPinned,
  showUsername,
  currentUserId,
  activeDeleteMenu,
  deleteMenuRef,
  handleSetReply,
  handleReact,
  openDeleteMenu,
  openLightbox,
  openMediaGallery,
  isMediaLoaded,
  onRequestMediaLoad,
  isMediaLoadInProgress,
  mediaLoadProgress,
  loadedMediaSrc,
  onRequestDownload,
  scrollToMessage,
  isSelectModeActive,
  isSelected,
  handleToggleSelectMessage,
  setActiveDeleteMenu,
  handleCopy,
  handleOpenReport,
  handleStartEdit,
  handleCancelSelectMode,
  isMobileView,
  onOpenReactionPicker,
  setReactionsPopup,
  selectedMessages,
  handleOpenFullEmojiPicker,
  editingMessageId,
  onVideoFullscreenEnter,
  onResumeUpload,
  onCancelUpload,
  onDiscardUpload,
  onMediaError,
  quotedGroupInfo,
  quotedPreviewThumbUrl: passedQuotedThumbUrl,
  onOpenQuotedMedia,
  readOnly = false,
  onShowToast,
}: MessageItemProps) => {
  const isEditing = editingMessageId === msg.id;
  const quotedPreviewThumbUrl = passedQuotedThumbUrl ||
    (msg.replyingTo && !msg.replyingTo.isDeleted && (msg.replyingTo.type === 'image' || msg.replyingTo.type === 'video')
      ? getQuotedPreviewThumbUrl(msg.replyingTo.type, msg.replyingTo.url)
      : '');
  const messageBubbleRef = useRef<HTMLDivElement>(null!);
  const [menuPos, setMenuPos] = useState<{ top?: number; bottom?: number; right?: number; left?: number } | null>(null);
  
  const isMediaOrTransfer = msg.type !== 'text' || Boolean(msg.url) || Boolean(transferManager.getTransfer(msg.id));
  const [transferInfo, setTransferInfo] = useState<TransferInfo | undefined>(() => (isMediaOrTransfer ? transferManager.getTransfer(msg.id) : undefined));
  useEffect(() => {
    if (!isMediaOrTransfer) return;
    const unsubscribe = transferManager.subscribe((transfers) => {
      setTransferInfo(transfers.get(msg.id));
    });
    return () => { unsubscribe(); };
  }, [msg.id, isMediaOrTransfer]);
  const [resolvedContentSize, setResolvedContentSize] = useState<number | undefined>(() => {
    if (typeof msg.size === 'number' && msg.size > 0) return msg.size;
    const safeUrl = sanitizeMediaUrl(msg.url);
    return safeUrl ? inferredContentLengthByUrlCache.get(safeUrl) : undefined;
  });
  const [hasEnteredSizeViewport, setHasEnteredSizeViewport] = useState<boolean>(
    () => typeof IntersectionObserver === 'undefined'
  );

  const messageWithResolvedSize = useMemo<Message>(() => {
    if (typeof resolvedContentSize !== 'number' || resolvedContentSize <= 0 || msg.size === resolvedContentSize) {
      return msg;
    }
    return { ...msg, size: resolvedContentSize };
  }, [msg, resolvedContentSize]);

  useEffect(() => {
    if (typeof msg.size === 'number' && msg.size > 0) {
      setResolvedContentSize(msg.size);
      const safeUrl = sanitizeMediaUrl(msg.url);
      if (safeUrl) setInferredContentLengthCache(safeUrl, msg.size);
      return;
    }

    const safeUrl = sanitizeMediaUrl(msg.url);
    if (!safeUrl) {
      setResolvedContentSize(undefined);
      return;
    }

    setResolvedContentSize(inferredContentLengthByUrlCache.get(safeUrl));
  }, [msg.id, msg.size, msg.url]);

  const needsSizeProbe =
    !(typeof msg.size === 'number' && msg.size > 0) &&
    Boolean(msg.url) &&
    (msg.type === 'image' || msg.type === 'video' || msg.type === 'file');

  useEffect(() => {
    if (!needsSizeProbe || hasEnteredSizeViewport) return;
    const safeUrl = sanitizeMediaUrl(msg.url);
    if (!safeUrl || inferredContentLengthByUrlCache.has(safeUrl)) return;
    return observeViewportVisibility(messageRowRef.current, (isVisible) => {
      if (isVisible) {
        setHasEnteredSizeViewport(true);
      }
    });
  }, [needsSizeProbe, hasEnteredSizeViewport, msg.url]);

  useEffect(() => {
    if (!needsSizeProbe || !hasEnteredSizeViewport) return;

    const safeUrl = sanitizeMediaUrl(msg.url);
    if (!safeUrl) return;
    if (inferredContentLengthByUrlCache.has(safeUrl)) return;

    const abortController = new AbortController();
    const metadataUrl = buildDownloadProxyUrl(safeUrl, msg.originalName);
    const headers: Record<string, string> = {};
    const activeRoomId = getStoredValue('pulse_room_id') || getStoredValue('pulseRoomId');
    if (activeRoomId) headers['x-room-id'] = activeRoomId;
    const sessionToken = getSessionToken(activeRoomId || undefined);
    if (sessionToken) headers['x-session-token'] = sessionToken;
    const activeUserId = getStoredValue('pulse_user_id') || getStoredValue('pulseUserId');
    if (activeUserId) headers['x-user-id'] = activeUserId;

    void fetch(metadataUrl, {
      method: 'HEAD',
      headers,
      mode: 'cors',
      credentials: 'omit',
      cache: 'force-cache',
      signal: abortController.signal,
    }).then((response) => {
      if (!response.ok) return;
      const contentLengthHeader = response.headers.get('content-length');
      const parsedLength = contentLengthHeader ? Number.parseInt(contentLengthHeader, 10) : NaN;
      if (!Number.isFinite(parsedLength) || parsedLength <= 0) return;
      setInferredContentLengthCache(safeUrl, parsedLength);
      setResolvedContentSize(parsedLength);
    }).catch(() => {
      // Ignore metadata failures: UI can still function without explicit size.
    });

    return () => abortController.abort();
  }, [needsSizeProbe, hasEnteredSizeViewport, msg.id, msg.originalName, msg.url]);

  // Keep menuPos in sync: clear it whenever this row's menu is closed from outside.
  useEffect(() => {
    if (activeDeleteMenu !== msg.id) setMenuPos(null);
  }, [activeDeleteMenu, msg.id]);

  // Close menu on any scroll (e.g. user scrolls while menu is open).
  useEffect(() => {
    if (activeDeleteMenu !== msg.id || !menuPos) return;
    const close = () => { setActiveDeleteMenu(null); };
    document.addEventListener('scroll', close, true);
    return () => document.removeEventListener('scroll', close, true);
  }, [activeDeleteMenu, msg.id, menuPos, setActiveDeleteMenu]);

  const {
    messageRowRef,
    handleLongPressStart,
    handleLongPressMove,
    handleLongPressEnd,
    handleLongPressCancel,
    handleContextMenu,
    handleClickCapture,
  } = useMessageGestures({
    msg,
    isMobileView,
    isSelectModeActive,
    handleSetReply,
    handleToggleSelectMessage,
    readOnly,
  });

  const validReactions = useMemo(() => filterValidReactions(msg.reactions), [msg.reactions]);

  const currentUserReaction = useMemo(() => {
    for (const [emoji, users] of Object.entries(validReactions)) {
      if (users.some((r: { userId: string }) => r.userId === currentUserId)) {
        return emoji;
      }
    }
    return null;
  }, [validReactions, currentUserId]);

  const prevCurrentUserReaction = useRef<string | null>(currentUserReaction);

  useEffect(() => {
    if (currentUserReaction !== prevCurrentUserReaction.current) {
      if (currentUserReaction && prevCurrentUserReaction.current !== undefined) {
        if (isLastMessage && scrollToBottom) {
          setTimeout(() => {
            scrollToBottom();
          }, 150);
        } else if (messageRowRef.current) {
          setTimeout(() => {
            if (messageRowRef.current) {
              messageRowRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            }
          }, 150);
        }
      }
      prevCurrentUserReaction.current = currentUserReaction;
    }
  }, [currentUserReaction, isLastMessage, scrollToBottom]);

  const sender = msg.userId === currentUserId ? 'me' : 'other';

  const now = Date.now();
  const canEdit = canEditMessage(msg, currentUserId, now);
  const isDeleted = msg.isDeleted;
  const isAudioMessage = isAudioMedia(msg);
  const hasConstrainedMediaFrame = !isDeleted && Boolean(msg.url) && (
    isVideoMedia(msg) || isImageMedia(msg) || isAudioMessage
  );
  const handleVideoFullscreenEnterForMessage = useCallback(() => {
    onVideoFullscreenEnter?.(msg.id);
  }, [onVideoFullscreenEnter, msg.id]);

  const handleDownloadMessage = useCallback((targetMsg: Message) => {
    if (!targetMsg.url) return;
    const isAudio = isAudioMedia(targetMsg);
    const isVideo = isVideoMedia(targetMsg);
    const fallbackName = targetMsg.originalName || (isAudio ? 'voice-message.mp3' : isVideo ? 'video.mp4' : 'media.jpg');
    void downloadFile(targetMsg.url, fallbackName, undefined, undefined, !isVideo && !isAudio);
  }, []);

  const handleOpenMedia = useCallback(
    (url: string) => {
      if (openMediaGallery) {
        openMediaGallery([msg], 0);
      } else {
        openLightbox(url);
      }
    },
    [openMediaGallery, openLightbox, msg]
  );

  return (
    <React.Fragment>
      <MessageRow
        id={getMessageElementId(msg.id)}
        data-message-id={normalizeMessageId(msg.id)}
        data-mongo-id={normalizeMessageId(msg._id)}
        data-client-temp-id={normalizeMessageId((msg as any).clientTempId) || undefined}
        ref={messageRowRef}
        $sender={sender}
        $isSelected={isSelected}
        $isActiveDeleteMenu={activeDeleteMenu === msg.id}
        $isGrouped={!showUsername}
        onClickCapture={readOnly ? undefined : handleClickCapture}
        onContextMenu={readOnly ? undefined : handleContextMenu}
        onDoubleClick={readOnly ? undefined : (e) => {
          if (!isMobileView && !isSelectModeActive) {
            // Only quote when double-clicking *outside* the message bubble
            // (i.e. the empty space beside the bubble). If the double-click
            // target is inside the bubble, ignore it so normal text selection
            // and interactions work.
            if (messageBubbleRef.current && messageBubbleRef.current.contains(e.target as Node)) {
              return;
            }
            e.preventDefault();
            handleSetReply(msg);
          }
        }}
        onMouseDown={readOnly ? undefined : handleLongPressStart}
        onMouseUp={readOnly ? undefined : handleLongPressEnd}
        onTouchStart={readOnly ? undefined : handleLongPressStart}
        onTouchMove={readOnly ? undefined : handleLongPressMove}
        onTouchEnd={readOnly ? undefined : handleLongPressEnd}
        onTouchCancel={readOnly ? undefined : handleLongPressCancel}
      >
        {isSelectModeActive && (!isMobileView || selectedMessages.length > 1) && (
          <SelectCheckboxContainer
            data-checkbox
            onPointerDown={(e) => e.preventDefault()}
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.stopPropagation();
              handleToggleSelectMessage(msg.id);
            }}
          >
            <Checkbox checked={isSelected} />
          </SelectCheckboxContainer>
        )}
        <div
          style={{ position: 'relative', display: 'flex', flexDirection: 'column', alignItems: sender === 'me' ? 'flex-end' : 'flex-start', width: '100%' }}
        >
          {showUsername && <Username $sender={sender}>{msg.username}</Username>}
          <MessageBubble
            ref={messageBubbleRef}
            $sender={sender}
            $messageType={msg.type}
            $isUploading={msg.isUploading}
            $uploadError={msg.uploadError}
            style={{
              marginBottom: (!isDeleted && msg.reactions && Object.keys(msg.reactions).length > 0) ? '18px' : undefined,
              ...(isEditing ? {
                outline: '2px solid rgba(99, 102, 241, 0.55)',
                outlineOffset: '2px',
                boxShadow: '0 0 0 4px rgba(99, 102, 241, 0.12)',
              } : {}),
            }}
          >
            {isPinned && (
              <MessagePinIconWrapper $sender={sender}>
                <svg viewBox="0 0 24 24" fill="currentColor">
                  <path d="M16 12V4H17V2H7V4H8V12L6 14V16H11V22H13V16H18V14L16 12Z"/>
                </svg>
              </MessagePinIconWrapper>
            )}
            <MessageQuotedPreview
              msg={msg}
              currentUserId={currentUserId}
              sender={sender}
              quotedPreviewThumbUrl={quotedPreviewThumbUrl}
              scrollToMessage={scrollToMessage}
              quotedGroupInfo={quotedGroupInfo}
              onOpenQuotedMedia={onOpenQuotedMedia}
              onShowToast={onShowToast}
              constrainWidth={hasConstrainedMediaFrame}
            />
            {isDeleted ? (
              <>
                <MessageText style={{ fontStyle: 'italic', color: sender === 'me' ? '#bfdbfe' : '#a0aec0' }}>
                  {msg.deletedBy === 'admin' ? 'This message has been deleted by an admin.' : (msg.deletedBy === currentUserId ? 'You deleted this message.' : 'This message has been deleted.')}
                </MessageText>
                {!readOnly && !isMobileView && (
                  <MessageDesktopActions
                    msgId={msg.id}
                    sender={sender}
                    isDeleted={true}
                    openDeleteMenu={openDeleteMenu}
                    setMenuPos={setMenuPos}
                  />
                )}
                <FooterContainer $sender={sender}>
                  <Timestamp $sender={sender}>{new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</Timestamp>
                </FooterContainer>
              </>
            ) : (
              <>
                {!readOnly && !isMobileView && (
                  <MessageDesktopActions
                    msgId={msg.id}
                    sender={sender}
                    isDeleted={false}
                    onOpenReactionPicker={onOpenReactionPicker}
                    openDeleteMenu={openDeleteMenu}
                    setMenuPos={setMenuPos}
                  />
                )}
                {/* DeleteMenu rendered as fixed portal - see block after </MessageRow> */}
                {msg.type === 'text' && !msg.url && msg.text && (() => { const _u = detectFirstUrl(msg.text); return _u ? <LinkPreview url={_u} sender={sender} /> : null; })()}
                {renderMessageContent(
                  messageWithResolvedSize,
                  handleOpenMedia,
                  undefined,
                  sender,
                  handleVideoFullscreenEnterForMessage,
                  isMediaLoaded,
                  onRequestMediaLoad,
                  isMediaLoadInProgress,
                  mediaLoadProgress,
                  onRequestDownload,
                  transferInfo?.type === 'download' && (transferInfo.state === 'downloading' || transferInfo.state === 'paused'),
                  transferInfo?.type === 'download' ? transferInfo.progress : 0,
                  loadedMediaSrc,
                  transferInfo,
                  onResumeUpload,
                  onCancelUpload,
                  undefined,
                  isSelectModeActive,
                  onMediaError,
                  onDiscardUpload
                )}
                <FooterContainer $sender={sender}>
                  <Timestamp $sender={sender}>{msg.edited && <span>(edited) </span>}{new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</Timestamp>
                </FooterContainer>
              </>
            )}
            <MessageReactions
              msg={msg}
              sender={sender}
              isDeleted={isDeleted}
              selectedMessages={selectedMessages}
              validReactions={validReactions}
              currentUserReaction={currentUserReaction}
              handleReact={handleReact}
              handleCancelSelectMode={handleCancelSelectMode}
              handleOpenFullEmojiPicker={handleOpenFullEmojiPicker}
              setReactionsPopup={setReactionsPopup}
            />
          </MessageBubble>
        </div>
      </MessageRow>
      {!readOnly && activeDeleteMenu === msg.id && (
        <MessageActionMenuPortal
          msg={msg}
          menuPos={menuPos}
          deleteMenuRef={deleteMenuRef}
          currentUserId={currentUserId}
          canEdit={Boolean(canEdit)}
          handleSetReply={handleSetReply}
          setActiveDeleteMenu={setActiveDeleteMenu}
          handleToggleSelectMessage={handleToggleSelectMessage}
          handleStartEdit={handleStartEdit}
          handleCopy={handleCopy}
          handleOpenReport={handleOpenReport}
          onDownload={handleDownloadMessage}
        />
      )}
    </React.Fragment>
  );
});
