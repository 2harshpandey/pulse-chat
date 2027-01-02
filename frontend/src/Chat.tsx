import React, { useContext, useEffect, useCallback } from 'react';
import { LazyEmojiPicker } from './chat/components/LazyEmojiPicker';
import { useParams, useLocation } from 'react-router-dom';
import Auth from './Auth';
import { UserContext } from './UserContext';
import {
  clearOverlayGuardHistoryEntry,
  getSessionToken,
  getSignedTokenUserId,
  getStoredRoomProfile,
  isEditableElement,
  isNonTouchDevice,
  sanitizeMediaUrl,
  usePreserveVirtualKeyboard,
} from './chat/utils';
import { isTouchDevice } from './chat/constants';
import { getChatFontCssVars } from './shared/chatFonts';
import { audioCoordinator } from './chat/components/message';
import {
  stepActiveVideoSpeed,
  controlActiveVideo,
  seekActiveVideoToPercent,
  stepActiveVideoVolume,
  getVideoTimelinePercentFromKey,
  hasActiveVideoForPlaybackKeys,
  isActiveVideoFullscreen,
  getActiveVideoMessage,
  suppressNextFullscreenExitFocus,
} from './chat/VideoPlayer';
import {
  DragDropOverlay,
  DragDropCard,
  DragDropIconWrapper,
  DragDropTitle,
  DragDropSubtitle,
  AppContainer,
  LayoutContainer,
} from './chat/Chat.styles';
import {
  ChatHeader,
  UserSidebar,
  ReactionsOverlay,
  ChatModals,
  ChatWindowView,
  OtherTabOverlay,
} from './chat/components';
import { useChatController } from './chat/hooks';
import { useNoIndexRobots } from './seo';

interface ChatProps {
  isMe?: boolean;
  isTempLink?: boolean;
}

function ChatAuthenticated({ isMe, isTempLink }: ChatProps) {
  const c = useChatController({ isMe, isTempLink });
  usePreserveVirtualKeyboard();

  const handleOpenSearch = useCallback(() => {
    c.search.captureScrollBeforeSearch();
    if (!c.search.isSearchActive) {
      c.setIsUserListVisible(false);
      c.search.setIsSearchActive(true);
    } else {
      c.search.setActiveSearchQuery(c.search.chatSearchQuery);
    }
    setTimeout(() => {
      document.getElementById('chat-search-input')?.focus();
    }, 30);
  }, [c]);

  const handleLogout = useCallback(() => {
    c.composer.clearDraftOnLogout();
    if (c.ws.current && c.ws.current.readyState === WebSocket.OPEN) {
      c.ws.current.send(JSON.stringify({ type: 'user_logout', userId: c.userIdRef.current, roomId: c.roomId }));
    }
    if (c.overlayGuardPushed.current) {
      clearOverlayGuardHistoryEntry();
      c.overlayGuardPushed.current = false;
    }
    c.userContext?.logout(c.roomId);
  }, [c]);

  // Desktop / physical keyboard shortcuts
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const isMobileOS = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(
      typeof navigator !== 'undefined' ? navigator.userAgent || '' : ''
    );
    if (isMobileOS && isTouchDevice()) return;
    if (!isNonTouchDevice()) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if ((e as any).isComposing || e.keyCode === 229) return;
      const activeEl = document.activeElement as HTMLElement | null;
      const fsElement =
        typeof document !== 'undefined'
          ? ((document.fullscreenElement || (document as any).webkitFullscreenElement) as Element | null)
          : null;
      const isTypingInField =
        isEditableElement(activeEl) && (!fsElement || fsElement.contains(activeEl));

      const isBlockingModalOpen = Boolean(
        c.media.mediaGallery ||
        c.media.lightboxUrl ||
        c.media.showFilePreview ||
        c.selection.isDeleteConfirmationVisible ||
        c.selection.isReportModalVisible ||
        c.reactions.fullEmojiPickerPosition ||
        c.reactions.reactionsPopup
      );

      const triggerGoToBottom = () => {
        const shouldForceBottom =
          !c.msgs.hasMoreNewerMessagesRef.current && c.viewport.quoteJumpReturnStackRef.current.length === 0;
        c.composer.handleScrollToBottomButtonClick({
          preventDefault: () => {},
          stopPropagation: () => {},
        } as React.MouseEvent<HTMLButtonElement>);
        if (shouldForceBottom) {
          c.viewport.forceScrollToBottomAsync(true);
        }
      };

      const lowerKey = e.key.toLowerCase();

      // Ctrl+K / Cmd+K -> Search messages (works from anywhere when no blocking modal is open)
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.code === 'KeyK' || lowerKey === 'k')) {
        if (isBlockingModalOpen) return;
        e.preventDefault();
        e.stopPropagation();
        handleOpenSearch();
        return;
      }

      // Single-key shortcuts when not typing in an input/textarea
      if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && !isTypingInField) {
        if (e.key === 'End' && !isBlockingModalOpen) {
          e.preventDefault();
          e.stopPropagation();
          triggerGoToBottom();
          return;
        }
        // In-chat / native-fullscreen video playback shortcuts (MediaGalleryModal handles its own when open)
        if (!c.media.mediaGallery && !c.media.lightboxUrl && !c.media.showFilePreview && hasActiveVideoForPlaybackKeys()) {
          if (e.key === 'ArrowLeft') {
            e.preventDefault();
            e.stopPropagation();
            controlActiveVideo('seekBack');
            return;
          }
          if (e.key === 'ArrowRight') {
            e.preventDefault();
            e.stopPropagation();
            controlActiveVideo('seekForward');
            return;
          }
          // Up/Down arrow: volume step (±10%) for active video in fullscreen (desktop only)
          if (isActiveVideoFullscreen() && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
            e.preventDefault();
            e.stopPropagation();
            stepActiveVideoVolume(e.key === 'ArrowUp' ? 0.1 : -0.1);
            return;
          }
          if (lowerKey === 'p' || ((e.key === ' ' || e.code === 'Space') && isActiveVideoFullscreen())) {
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
          if (lowerKey === 'i' && !isBlockingModalOpen && isActiveVideoFullscreen()) {
            e.preventDefault();
            e.stopPropagation();
            controlActiveVideo('pip');
            return;
          }
          if (!isBlockingModalOpen && isActiveVideoFullscreen()) {
            const timelinePercent = getVideoTimelinePercentFromKey(e);
            if (timelinePercent !== null) {
              e.preventDefault();
              e.stopPropagation();
              seekActiveVideoToPercent(timelinePercent);
              return;
            }
            const fsMsg = getActiveVideoMessage();
            if (fsMsg && !fsMsg.isDeleted) {
              if (lowerKey === 'r') {
                e.preventDefault();
                e.stopPropagation();
                suppressNextFullscreenExitFocus();
                void (document.exitFullscreen?.() || (document as any).webkitExitFullscreen?.())?.catch?.(() => {});
                c.setIsUserListVisible(false);
                if (c.selection.isSelectModeActive) c.selection.handleCancelSelectMode();
                c.msgs.handleSetReply(fsMsg);
                return;
              }
              if (lowerKey === 'd' && fsMsg.url) {
                e.preventDefault();
                e.stopPropagation();
                const safeUrl = sanitizeMediaUrl(
                  (c.media.loadedMediaSrcById && c.media.loadedMediaSrcById[fsMsg.id]) || fsMsg.url
                );
                if (safeUrl) {
                  c.media.handleRequestDownload(fsMsg.id, safeUrl, fsMsg.originalName || 'video.mp4');
                }
                return;
              }
              if (e.key === 'Delete' || e.key === 'Backspace') {
                e.preventDefault();
                e.stopPropagation();
                void (document.exitFullscreen?.() || (document as any).webkitExitFullscreen?.())?.catch?.(() => {});
                c.selection.deleteForMe(fsMsg.id);
                return;
              }
            }
          }
        }
      }

      // Shift+Delete for single video in native fullscreen (Delete for everyone when eligible)
      if (
        e.shiftKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !isTypingInField &&
        e.key === 'Delete' &&
        !isBlockingModalOpen &&
        isActiveVideoFullscreen()
      ) {
        const fsMsg = getActiveVideoMessage();
        if (fsMsg && !fsMsg.isDeleted && c.selection.computeCanDeleteForEveryone([fsMsg])) {
          e.preventDefault();
          e.stopPropagation();
          void (document.exitFullscreen?.() || (document as any).webkitExitFullscreen?.())?.catch?.(() => {});
          c.selection.deleteForEveryone(fsMsg.id);
          return;
        }
      }

      // Alt+Shift shortcuts (destructive / session actions)
      if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey) {
        if (e.code === 'KeyC' || lowerKey === 'c') {
          e.preventDefault();
          c.composer.handleClearChat();
          return;
        }
        if (e.code === 'KeyL' || lowerKey === 'l') {
          e.preventDefault();
          handleLogout();
          return;
        }
      }

      // Alt shortcuts (safe across inputs and non-input focus)
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        if (e.code === 'BracketLeft' || e.key === '[') {
          if (audioCoordinator.stepActiveSpeed(-1) || stepActiveVideoSpeed(-1)) {
            e.preventDefault();
          }
          return;
        }
        if (e.code === 'BracketRight' || e.key === ']') {
          if (audioCoordinator.stepActiveSpeed(1) || stepActiveVideoSpeed(1)) {
            e.preventDefault();
          }
          return;
        }
        if (e.code === 'KeyM' || lowerKey === 'm') {
          e.preventDefault();
          c.audio.toggleSound();
          return;
        }
        if (e.code === 'KeyB' || lowerKey === 'b') {
          if (isBlockingModalOpen) return;
          if (c.msgs.pinnedMessages && c.msgs.pinnedMessages.length > 0) {
            e.preventDefault();
            void c.handleJumpToNextPinned();
          }
          return;
        }
        if (e.code === 'KeyO' || lowerKey === 'o') {
          if (isBlockingModalOpen) return;
          e.preventDefault();
          if (!c.isUserListVisible) {
            c.setIsUserListVisible(true);
          }
          window.dispatchEvent(new CustomEvent('pulse:toggle-sidebar-tab'));
          return;
        }
        if (e.key === 'ArrowDown' || e.code === 'ArrowDown') {
          if (isBlockingModalOpen) return;
          e.preventDefault();
          triggerGoToBottom();
          return;
        }
        if (e.code === 'KeyE' || lowerKey === 'e') {
          if (c.selection.isSelectModeActive || isBlockingModalOpen) return;
          e.preventDefault();
          c.composer.setIsPlusMenuOpen(false);
          if (c.composer.emojiPickerPosition) {
            c.composer.closeEmojiPicker(false);
          } else {
            const anchorEl = c.composer.plusButtonRef.current || c.composer.emojiButtonRef.current;
            const rect = anchorEl?.getBoundingClientRect() || new DOMRect(20, window.innerHeight - 60, 40, 40);
            c.composer.handleOpenEmojiPicker(rect);
          }
          return;
        }
        if (e.code === 'KeyG' || lowerKey === 'g') {
          if (c.selection.isSelectModeActive || isBlockingModalOpen) return;
          e.preventDefault();
          c.composer.setIsPlusMenuOpen(false);
          if (c.media.showGifPicker) {
            c.media.closeGifPicker();
          } else {
            c.media.gifPickerOpenedAtRef.current = Date.now();
            c.media.openGifPicker();
          }
          return;
        }
        if (e.code === 'KeyF' || lowerKey === 'f') {
          if (c.selection.isSelectModeActive || isBlockingModalOpen) return;
          e.preventDefault();
          c.composer.setIsPlusMenuOpen(false);
          c.media.notifyNativeFilePickerOpen();
          c.media.fileInputRef.current?.click();
        }
      }
    };

    document.addEventListener('keydown', handleKeyDown, true);
    return () => document.removeEventListener('keydown', handleKeyDown, true);
  }, [c, handleLogout, handleOpenSearch]);

  return (
    <>
      <DragDropOverlay $isVisible={c.media.isDragging}>
        <DragDropCard>
          <DragDropIconWrapper>
            <svg
              width="72"
              height="72"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <polyline points="16 16 12 12 8 16" />
              <line x1="12" y1="12" x2="12" y2="21" />
              <path d="M20.39 18.39A5 5 0 0 0 18 9h-1.26A8 8 0 1 0 3 16.3" />
            </svg>
          </DragDropIconWrapper>
          <DragDropTitle>Drop your file here</DragDropTitle>
          <DragDropSubtitle>Images, videos, PDFs and more - release to upload</DragDropSubtitle>
        </DragDropCard>
      </DragDropOverlay>

      {c.composer.emojiPickerPosition && !c.viewport.isMobileView && (
        <div
          ref={c.composer.emojiPickerRef}
          style={(() => {
            const pickerWidth = 350;
            let top = c.composer.emojiPickerPosition.top - 450;
            let left = c.composer.emojiPickerPosition.left;
            if (top < 0) top = c.composer.emojiPickerPosition.bottom + 10;
            if (left + pickerWidth > window.innerWidth) left = window.innerWidth - pickerWidth - 10;
            if (left < 0) left = 10;
            return { position: 'absolute' as const, top: `${top}px`, left: `${left}px`, zIndex: 21 };
          })()}
        >
          <LazyEmojiPicker
            onEmojiClick={c.composer.handleEmojiClick}
            autoFocusSearch={false}
            isDark={c.isDark}
            lazyLoadEmojis={true}
          />
        </div>
      )}

      <ReactionsOverlay
        reactionPickerData={c.reactions.reactionPickerData}
        reactionPickerRef={c.reactions.reactionPickerRef}
        onReact={c.reactions.handleReact}
        onOpenFullEmojiPicker={c.reactions.handleOpenFullEmojiPicker}
        reactionsPopup={c.reactions.reactionsPopup}
        currentUserId={c.userIdRef.current}
        onCloseReactionsPopup={() => c.reactions.setReactionsPopup(null)}
      />

      <div
        style={{
          display: 'contents',
          ...(getChatFontCssVars(
            c.socket.chatFont,
            c.socket.chatFontBold,
            c.socket.chatFontItalic
          ) as React.CSSProperties),
        }}
      >
      <AppContainer>
        <ChatHeader
          isConnected={c.socket.isConnected}
          isBrowserOnline={c.isBrowserOnline}
          isSoundEnabled={c.audio.isSoundEnabled}
          isSoundToggleAnimating={c.audio.isSoundToggleAnimating}
          onToggleSound={c.audio.toggleSound}
          isDark={c.isDark}
          onToggleTheme={c.toggleTheme}
          isSearchActive={c.search.isSearchActive}
          isSearchClosing={c.search.isSearchClosing}
          searchQuery={c.search.chatSearchQuery}
          onSearchQueryChange={(val) => {
            c.search.setChatSearchQuery(val);
            if (val.trim() === '') {
              c.search.setActiveSearchQuery('');
            }
          }}
          onSearchKeyDown={(e) => {
            if (e.nativeEvent && ((e.nativeEvent as any).isComposing || (e as any).keyCode === 229)) {
              return;
            }
            if (e.key === 'Escape') {
              c.search.resetSearch();
            } else if (e.key === 'Enter') {
              c.search.captureScrollBeforeSearch();
              c.search.setActiveSearchQuery(c.search.chatSearchQuery);
            }
          }}
          onOpenSearch={handleOpenSearch}
          onCloseSearch={(e) => {
            e.stopPropagation();
            if (!c.search.isSearchActive) return;
            c.search.resetSearch();
          }}
          isUserListVisible={c.isUserListVisible}
          onToggleUserList={() => {
            const nextVisible = !c.isUserListVisible;
            if (nextVisible && typeof document !== 'undefined') {
              const active = document.activeElement;
              if (
                active instanceof HTMLElement &&
                (active === c.messageInputRef.current ||
                  active.tagName === 'TEXTAREA' ||
                  active.tagName === 'INPUT' ||
                  active.isContentEditable)
              ) {
                active.blur();
              }
              c.messageInputRef.current?.blur();
            }
            c.setIsUserListVisible(nextVisible);
          }}
          onHeaderButtonPointerDown={c.composer.handleHeaderButtonPointerDown}
          onNavigateHome={() => c.navigate('/')}
        />

        <LayoutContainer>
          <ChatWindowView chat={c} />

          <UserSidebar
            isVisible={c.isUserListVisible}
            onClose={() => c.setIsUserListVisible(false)}
            onlineUsers={c.socket.onlineUsers}
            currentUserId={c.userIdRef.current}
            roomId={c.roomId}
            onClearChat={c.composer.handleClearChat}
            openMediaGallery={c.media.openMediaGallery}
            openLightbox={c.media.openLightbox}
            loadedMediaMessageSet={c.loadedMediaMessageSet}
            loadedMediaSrcById={c.media.loadedMediaSrcById}
            onShowToast={c.msgs.triggerAlbumDownloadToast}
            onLogout={handleLogout}
          />
        </LayoutContainer>
      </AppContainer>

      <ChatModals
        isDark={c.isDark}
        isMobileView={c.viewport.isMobileView}
        fullEmojiPickerRef={c.fullEmojiPickerRef}
        selection={c.selection}
        reactions={c.reactions}
        media={c.media}
        onSendFromPreview={c.composer.handleSendFromPreview}
        onCaptionTyping={c.socket.handleTyping}
        onSetReply={(message) => {
          c.setIsUserListVisible(false);
          if (c.selection.isSelectModeActive) {
            c.selection.handleCancelSelectMode();
          }
          c.msgs.handleSetReply(message);
        }}
        allMessages={c.msgs.messages}
      />

      <OtherTabOverlay
        isOpen={c.isDisplacedByOtherTab}
        onUseHere={c.handleClaimTabHere}
      />
      </div>
    </>
  );
}

function Chat({ isMe, isTempLink }: ChatProps = {}) {
  useNoIndexRobots();
  const userContext = useContext(UserContext);
  const { token: tempToken, roomId: urlRoomId } = useParams<{ token?: string; roomId?: string }>();
  const location = useLocation();
  const locationState = location.state as { autoJoin?: boolean } | null;
  const isMeRoom = isMe || urlRoomId?.toLowerCase() === 'me';
  const verifiedTempRoom = (isTempLink && tempToken && typeof sessionStorage !== 'undefined')
    ? sessionStorage.getItem(`pulseVerifiedTemp_${tempToken}`)
    : null;
  const roomId = isMeRoom
    ? 'me'
    : (urlRoomId || verifiedTempRoom || (isTempLink ? '' : (userContext?.profile?.roomId || 'me')));

  const needsTempLinkAuth = Boolean(isTempLink && tempToken && !verifiedTempRoom);
  const needsAutoJoinReauth = Boolean(locationState?.autoJoin);
  const roomSessionToken = roomId ? getSessionToken(roomId) : null;

  const activeRoomProfile = React.useMemo(() => {
    if (!roomId || needsTempLinkAuth || needsAutoJoinReauth || !roomSessionToken) {
      return null;
    }
    const ctxProfile = userContext?.profile;
    if (ctxProfile && (!ctxProfile.roomId || ctxProfile.roomId.toLowerCase() === roomId.toLowerCase())) {
      const tokenUserId = getSignedTokenUserId(roomSessionToken);
      return {
        ...ctxProfile,
        userId: tokenUserId || ctxProfile.userId,
        roomId: ctxProfile.roomId || roomId,
      };
    }
    return getStoredRoomProfile(roomId);
  }, [roomId, needsTempLinkAuth, needsAutoJoinReauth, roomSessionToken, userContext?.profile]);

  const isContextSyncedToRoom = Boolean(
    activeRoomProfile &&
    userContext?.profile &&
    userContext.profile.userId === activeRoomProfile.userId &&
    userContext.profile.username === activeRoomProfile.username &&
    (userContext.profile.roomId || '').toLowerCase() === activeRoomProfile.roomId.toLowerCase()
  );

  React.useEffect(() => {
    if (!activeRoomProfile || !userContext?.login || isContextSyncedToRoom) return;
    userContext.login(activeRoomProfile);
  }, [activeRoomProfile, isContextSyncedToRoom, userContext]);

  if (!activeRoomProfile || needsTempLinkAuth || needsAutoJoinReauth) {
    return <Auth onAuthSuccess={userContext?.login ?? (() => {})} tempToken={tempToken || null} roomId={roomId} />;
  }

  if (!isContextSyncedToRoom) {
    return <div style={{ minHeight: '100dvh', background: 'var(--bg-primary)' }} />;
  }

  return (
    <ChatAuthenticated
      key={`${activeRoomProfile.userId}_${roomId}`}
      isMe={isMeRoom}
      isTempLink={isTempLink}
    />
  );
}

export default Chat;
