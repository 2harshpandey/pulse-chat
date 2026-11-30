import React, { useState, useEffect, useLayoutEffect, useRef, useContext, useMemo, useCallback } from 'react';
import { UserContext, type PresenceActivity } from '../../UserContext';
import { useTheme } from '../../ThemeContext';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { NEWER_LOAD_TRIGGER_PX, MAX_MESSAGES_WINDOW } from '../constants';
import { recordChatScroll } from '../chatScrollState';
import { formatPageTitle, getRoomDisplayLabel, useDocumentTitle } from '../../pageTitle';
import type { Message } from '../types';
import { getUserIdForRoom, resolveApiBaseUrl, downloadFile, findMessageElement, canEditMessage, setCookie } from '../utils';
import { isAudioMedia, isVideoMedia } from '../../shared/mediaTypes';
import { albumDownloadManager } from '../albumDownloadManager';
import {
  useChatAudio,
  useChatSearch,
  useChatViewport,
  IS_AT_BOTTOM_THRESHOLD_PX,
  useChatMedia,
  useChatMessages,
  useChatReactions,
  useChatSelection,
  useChatWebSocket,
  useChatOverlayGuard,
  useChatComposer,
  useChatMessageNavigation,
  useTabSessionLock,
  useTabUnreadIndicator,
} from './';

const EMPTY_SELECTED_MESSAGE_IDS = new Set<string>();

export interface UseChatControllerProps {
  isMe?: boolean;
  isTempLink?: boolean;
}

export function useChatController({ isMe, isTempLink }: UseChatControllerProps = {}) {
  const userContext = useContext(UserContext);
  const { token: tempToken, roomId: urlRoomId } = useParams<{ token?: string; roomId?: string }>();
  const roomId = isMe ? 'me' : (urlRoomId || userContext?.profile?.roomId || 'me');
  const { isDark, toggleTheme } = useTheme();
  const navigate = useNavigate();
  const location = useLocation();
  const activeUserId = userContext?.profile?.userId || getUserIdForRoom(roomId);
  const userIdRef = useRef<string>(activeUserId);
  userIdRef.current = activeUserId;
  const chatContainerRef = useRef<HTMLDivElement>(null);
  const messageInputRef = useRef<HTMLTextAreaElement>(null!);
  const inputOverlayRef = useRef<HTMLDivElement>(null);
  const fullEmojiPickerRef = useRef<HTMLDivElement>(null!);
  const initialTopMostItemIndexRef = useRef<number | null>(null);

  const inputMessageRef = useRef('');
  const inputListenersRef = useRef<Set<() => void>>(new Set());
  const subscribeInputMessage = useCallback((listener: () => void) => {
    inputListenersRef.current.add(listener);
    return () => {
      inputListenersRef.current.delete(listener);
    };
  }, []);
  const getInputMessageSnapshot = useCallback(() => inputMessageRef.current, []);
  const setInputMessage: React.Dispatch<React.SetStateAction<string>> = useCallback((action) => {
    const prev = inputMessageRef.current;
    const next = typeof action === 'function' ? action(prev) : action;
    if (next === prev) return;
    inputMessageRef.current = next;
    inputListenersRef.current.forEach((listener) => listener());
  }, []);

  const [isBrowserOnline, setIsBrowserOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  useEffect(() => {
    if (typeof window !== 'undefined') {
      const handleOnline = () => setIsBrowserOnline(true);
      const handleOffline = () => setIsBrowserOnline(false);
      window.addEventListener('online', handleOnline);
      window.addEventListener('offline', handleOffline);
      return () => {
        window.removeEventListener('online', handleOnline);
        window.removeEventListener('offline', handleOffline);
      };
    }
  }, []);

  const [isUserListVisible, setIsUserListVisible] = useState(false);
  const [roomName, setRoomName] = useState('');
  const ws = useRef<WebSocket | null>(null);
  const overlayGuardPushed = useRef(false);
  const apiBase = resolveApiBaseUrl();

  // Keep persisted active roomId synchronized when navigating between rooms cleanly
  useEffect(() => {
    if (!userContext?.profile || !roomId) return;
    try {
      localStorage.setItem('pulseRoomId', roomId);
      setCookie('pulseRoomId', roomId, 30);
    } catch (_) {}
  }, [userContext?.profile, roomId]);

  // Redirect meta roomId if needed and capture canonical room name
  useEffect(() => {
    setRoomName('');
    const lowerRoom = (roomId || '').toLowerCase();
    if (userContext?.profile && roomId && lowerRoom !== 'me') {
      fetch(`${apiBase}/api/rooms/${roomId}/meta`)
        .then((res) => res.json())
        .then((data) => {
          if (data && data.id && data.id !== roomId) {
            navigate(data.id === 'me' ? '/me' : `/room/${data.id}`, { replace: true, state: location.state });
            return;
          }
          if (data && data.name) {
            setRoomName(String(data.name));
          }
        })
        .catch(console.error);
    }
  }, [userContext?.profile, roomId, navigate, location.state, apiBase]);

  const chatPageTitle = formatPageTitle(getRoomDisplayLabel(roomId, roomName, isTempLink));
  useDocumentTitle(chatPageTitle);

  // Viewport Hook
  const viewport = useChatViewport({
    chatContainerRef,
    inputOverlayRef,
    messageInputRef,
  });

  // Audio Hook
  const audio = useChatAudio(Boolean(userContext?.profile));

  // Messages Hook
  const msgs = useChatMessages({
    userId: activeUserId,
    roomId,
    apiBase,
    chatContainerRef,
    isAtBottomRef: viewport.isAtBottomRef,
    inputMessageRef,
    setInputMessage,
    resetInputLayerHeight: viewport.resetInputLayerHeight,
    syncInputLayerLayout: viewport.syncInputLayerLayout,
    messageInputRef,
    scrollToBottom: viewport.scrollToBottom,
    syncBottomStateFromScroller: viewport.syncBottomStateFromScroller,
    setNewMessagesWhileScrolledUp: viewport.setNewMessagesWhileScrolledUp,
  });

  // Reactions Hook
  const reactions = useChatReactions({
    userId: activeUserId,
    userProfile: userContext?.profile,
    roomId,
    ws,
    setMessages: msgs.setMessages,
    chatContainerRef,
  });

  // Selection Hook
  const selection = useChatSelection({
    userId: activeUserId,
    roomId,
    ws,
    messages: msgs.messages,
    setMessages: msgs.setMessages,
    chatContainerRef,
    isAtBottomRef: viewport.isAtBottomRef,
    overlayGuardPushed,
  });

  // Search Hook
  const search = useChatSearch({
    messages: msgs.messages,
    chatContainerRef,
    isAtBottomRef: viewport.isAtBottomRef,
    apiBase,
    roomId,
    userId: activeUserId,
    filterVisibleMessages: msgs.filterVisibleMessages,
    normalizeMessage: msgs.normalizeMessage,
  });

  // Navigation Hook
  const nav = useChatMessageNavigation({
    apiBase,
    roomId,
    userId: activeUserId,
    messagesRef: msgs.messagesRef,
    setMessages: msgs.setMessages,
    historyLoaded: msgs.historyLoaded,
    chatContainerRef,
    replyingTo: msgs.replyingTo,
    activeSearchQuery: search.activeSearchQuery,
    resetSearch: search.resetSearch,
    quoteJumpReturnStackRef: viewport.quoteJumpReturnStackRef,
    clearPendingBottomScrollTimers: viewport.clearPendingBottomScrollTimers,
    engageQuoteJumpLock: viewport.engageQuoteJumpLock,
    scheduleProgrammaticScrollSuppression: viewport.scheduleProgrammaticScrollSuppression,
    lastAtBottomStateRef: viewport.lastAtBottomStateRef,
    isAtBottomRef: viewport.isAtBottomRef,
    setIsScrollToBottomVisible: viewport.setIsScrollToBottomVisible,
    shouldSuppressProgrammaticScroll: viewport.shouldSuppressProgrammaticScroll,
    filterVisibleMessages: msgs.filterVisibleMessages,
    normalizeMessage: msgs.normalizeMessage,
    markDeletedReplyTargets: msgs.markDeletedReplyTargets,
    groupStartMessageIdsRef: msgs.groupStartMessageIdsRef,
    setFirstItemIndex: msgs.setFirstItemIndex,
    firstItemIndexRef: msgs.firstItemIndexRef,
    setNewMessagesWhileScrolledUp: viewport.setNewMessagesWhileScrolledUp,
    messageTailSnapshotRef: msgs.messageTailSnapshotRef,
    getMessageCursor: msgs.getMessageCursor,
    oldestLoadedAtRef: msgs.oldestLoadedAtRef,
    setOldestLoadedAt: msgs.setOldestLoadedAt,
    newestLoadedAtRef: msgs.newestLoadedAtRef,
    setNewestLoadedAt: msgs.setNewestLoadedAt,
    setHasMoreOlderMessages: msgs.setHasMoreOlderMessages,
    hasMoreOlderMessagesRef: msgs.hasMoreOlderMessagesRef,
    setHasMoreNewerMessages: msgs.setHasMoreNewerMessages,
    hasMoreNewerMessagesRef: msgs.hasMoreNewerMessagesRef,
    isLoadingOlderRef: msgs.isLoadingOlderRef,
    bumpHistoryEpoch: msgs.bumpHistoryEpoch,
    fetchAndPrependOlderMessages: msgs.fetchAndPrependOlderMessages,
  });

  const setPresenceActivityRef = useRef<(act: PresenceActivity | null) => void>(() => {});
  const handlePresenceActivity = useCallback((act: PresenceActivity | null) => {
    setPresenceActivityRef.current(act);
  }, []);

  const startSendingActivityRef = useRef<(act: PresenceActivity) => void>(() => {});
  const handleStartSendingActivity = useCallback((act: PresenceActivity) => {
    startSendingActivityRef.current(act);
  }, []);

  const stopSendingActivityRef = useRef<() => void>(() => {});
  const handleStopSendingActivity = useCallback(() => {
    stopSendingActivityRef.current();
  }, []);

  const safeSendRef = useRef<(payload: any) => boolean>(() => false);
  const handleSafeSend = useCallback((payload: any) => safeSendRef.current(payload), []);

  // Media Hook
  const media = useChatMedia({
    messages: msgs.messages,
    setMessages: msgs.setMessages,
    userId: activeUserId,
    apiBase,
    roomId,
    isLoggedIn: Boolean(userContext?.profile),
    isDesktopInteraction: viewport.isDesktopInteraction,
    inputMessage: '',
    inputMessageRef,
    setInputMessage,
    resetInputLayerHeight: viewport.resetInputLayerHeight,
    ws,
    safeSend: handleSafeSend,
    setPresenceActivity: handlePresenceActivity,
    startSendingActivity: handleStartSendingActivity,
    stopSendingActivity: handleStopSendingActivity,
    messageInputRef,
  });

  // Same-browser multi-tab session coordination
  const tabLock = useTabSessionLock({
    userId: activeUserId,
    roomId,
    enabled: Boolean(userContext?.profile),
    onDisplaced: () => {
      if (ws.current) {
        try {
          ws.current.onclose = null;
          ws.current.close(1000, 'another_tab');
        } catch (_) {}
        ws.current = null;
      }
      if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
    },
  });

  // Desktop browser tab unread badge & title notification while tab/window is idle
  useTabUnreadIndicator({
    roomId,
    userId: activeUserId,
    enabled: Boolean(userContext?.profile) && !tabLock.isDisplacedByOtherTab,
    baseTitle: chatPageTitle,
  });

  // WebSocket Hook
  const socket = useChatWebSocket({
    ws,
    userId: activeUserId,
    roomId,
    tempToken,
    userProfile: userContext?.profile,
    logout: () => userContext?.logout(roomId),
    overlayGuardPushed,
    playNotificationSound: audio.playNotificationSound,
    setMessages: msgs.setMessages,
    messagesRef: msgs.messagesRef,
    setPinnedMessages: msgs.setPinnedMessages,
    setCurrentPinnedIndex: msgs.setCurrentPinnedIndex,
    setHistoryLoaded: msgs.setHistoryLoaded,
    setHistorySessionId: msgs.setHistorySessionId,
    setFirstItemIndex: msgs.setFirstItemIndex,
    setOldestLoadedAt: msgs.setOldestLoadedAt,
    oldestLoadedAtRef: msgs.oldestLoadedAtRef,
    setHasMoreOlderMessages: msgs.setHasMoreOlderMessages,
    hasMoreOlderMessagesRef: msgs.hasMoreOlderMessagesRef,
    setHasMoreNewerMessages: msgs.setHasMoreNewerMessages,
    hasMoreNewerMessagesRef: msgs.hasMoreNewerMessagesRef,
    setNewestLoadedAt: msgs.setNewestLoadedAt,
    newestLoadedAtRef: msgs.newestLoadedAtRef,
    setNewMessagesWhileScrolledUp: viewport.setNewMessagesWhileScrolledUp,
    messageTailSnapshotRef: msgs.messageTailSnapshotRef,
    groupStartMessageIdsRef: msgs.groupStartMessageIdsRef,
    hasInitialScrolled: viewport.hasInitialScrolled,
    initialHistoryBottomStabilized: viewport.initialHistoryBottomStabilized,
    suppressInitialBottomPinRef: viewport.suppressInitialBottomPinRef,
    initialTopMostItemIndexRef,
    normalizeMessage: msgs.normalizeMessage,
    filterVisibleMessages: msgs.filterVisibleMessages,
    getMessageCursor: msgs.getMessageCursor,
    appendMessageToWindow: msgs.appendMessageToWindow,
    setSearchResults: search.setSearchResults,
    setReplyingTo: msgs.setReplyingTo,
    setIsSubmittingReport: selection.setIsSubmittingReport,
    setReportError: selection.setReportError,
    setReportReason: selection.setReportReason,
    setReportTargetMessage: selection.setReportTargetMessage,
    setIsReportModalVisible: selection.setIsReportModalVisible,
    isNativeFilePickerOpenRef: media.isNativeFilePickerOpenRef,
    tabId: tabLock.tabId,
    isTabBlockedRef: tabLock.isTabBlockedRef,
    isCheckingTabLockRef: tabLock.isCheckingTabLockRef,
    forceTakeoverRef: tabLock.forceTakeoverRef,
    tabClaimEpoch: tabLock.tabClaimEpoch,
    onSessionDisplaced: tabLock.markDisplacedExternally,
  });

  setPresenceActivityRef.current = socket.setPresenceActivity;
  startSendingActivityRef.current = socket.startSendingActivity;
  stopSendingActivityRef.current = socket.stopSendingActivity;
  safeSendRef.current = socket.safeSend;

  // Composer Hook
  const composer = useChatComposer({
    inputMessage: '',
    setInputMessage,
    inputMessageRef,
    subscribeInputMessage,
    getInputMessageSnapshot,
    userId: activeUserId,
    roomId,
    userProfile: userContext?.profile,
    ws,
    safeSend: handleSafeSend,
    apiBase,
    isMobileView: viewport.isMobileView,
    stableViewportHeightRef: viewport.stableViewportHeightRef,
    chatContainerRef,
    messageInputRef,
    inputOverlayRef,
    skipNextInputLayoutSyncRef: viewport.skipNextInputLayoutSyncRef,
    syncInputLayerLayout: viewport.syncInputLayerLayout,
    resetInputLayerHeight: viewport.resetInputLayerHeight,
    handleTyping: socket.handleTyping,
    setPresenceActivity: socket.setPresenceActivity,
    startSendingActivity: socket.startSendingActivity,
    stopSendingActivity: socket.stopSendingActivity,
    editingMessageId: msgs.editingMessageId,
    setEditingMessageId: msgs.setEditingMessageId,
    editingMessageOriginalText: msgs.editingMessageOriginalText,
    priorDraftBeforeEdit: msgs.priorDraftBeforeEdit,
    handleStartEdit: msgs.handleStartEdit,
    handleCancelEdit: msgs.handleCancelEdit,
    replyingTo: msgs.replyingTo,
    setReplyingTo: msgs.setReplyingTo,
    stagedFile: media.stagedFile,
    setStagedFile: media.setStagedFile,
    stagedFiles: media.stagedFiles,
    setStagedFiles: media.setStagedFiles,
    showFilePreview: media.showFilePreview,
    setShowFilePreview: media.setShowFilePreview,
    previewCaption: media.previewCaption,
    setPreviewCaption: media.setPreviewCaption,
    setPreviewActiveIndex: media.setPreviewActiveIndex,
    preMediaDraft: media.preMediaDraft,
    setPreMediaDraft: media.setPreMediaDraft,
    stageFilesForPreview: media.stageFilesForPreview,
    consumePreUpload: media.consumePreUpload,
    handleRequestCloseFilePreview: media.handleRequestCloseFilePreview,
    stagedGif: media.stagedGif,
    setStagedGif: media.setStagedGif,
    closeGifPicker: media.closeGifPicker,
    gifPickerRef: media.gifPickerRef,
    lightboxUrl: media.lightboxUrl,
    closeLightbox: media.closeLightbox,
    isSelectModeActive: selection.isSelectModeActive,
    isDeleteConfirmationVisible: selection.isDeleteConfirmationVisible,
    isUserListVisible,
    deleteMenuRef: selection.deleteMenuRef,
    setActiveDeleteMenu: selection.setActiveDeleteMenu,
    messagesRef: msgs.messagesRef,
    setMessages: msgs.setMessages,
    appendMessageToWindow: msgs.appendMessageToWindow,
    hasMoreNewerMessagesRef: msgs.hasMoreNewerMessagesRef,
    jumpToLatestMessages: msgs.jumpToLatestMessages,
    activeSearchQuery: search.activeSearchQuery,
    chatSearchQuery: search.chatSearchQuery,
    isSearchActive: search.isSearchActive,
    resetSearch: search.resetSearch,
    forceScrollToBottomAsync: viewport.forceScrollToBottomAsync,
    scrollToBottom: viewport.scrollToBottom,
    syncBottomStateFromScroller: viewport.syncBottomStateFromScroller,
    quoteJumpReturnStackRef: viewport.quoteJumpReturnStackRef,
    scrollToLoadedMessage: nav.scrollToLoadedMessage,
    setNewMessagesWhileScrolledUp: viewport.setNewMessagesWhileScrolledUp,
    clearQuoteJumpSuppression: viewport.clearQuoteJumpSuppression,
    setHasMoreOlderMessages: msgs.setHasMoreOlderMessages,
    setOldestLoadedAt: msgs.setOldestLoadedAt,
    setFirstItemIndex: msgs.setFirstItemIndex,
  });

  // Overlay Guard Hook
  useChatOverlayGuard({
    isLoggedIn: Boolean(userContext?.profile),
    isSelectModeActive: selection.isSelectModeActive,
    selectedMessageCount: selection.selectedMessages.length,
    setSelectedMessages: selection.setSelectedMessages,
    setIsSelectModeActive: selection.setIsSelectModeActive,
    isDeleteConfirmationVisible: selection.isDeleteConfirmationVisible,
    setIsDeleteConfirmationVisible: selection.setIsDeleteConfirmationVisible,
    isReportModalVisible: selection.isReportModalVisible,
    setIsReportModalVisible: selection.setIsReportModalVisible,
    setReportError: selection.setReportError,
    setIsSubmittingReport: selection.setIsSubmittingReport,
    lightboxUrl: media.lightboxUrl,
    setLightboxUrl: media.setLightboxUrl,
    isUserListVisible,
    setIsUserListVisible,
    replyingTo: msgs.replyingTo,
    setReplyingTo: msgs.setReplyingTo,
    showGifPicker: media.showGifPicker,
    closeGifPicker: media.closeGifPicker,
    emojiPickerPosition: composer.emojiPickerPosition,
    closeEmojiPicker: composer.closeEmojiPicker,
    fullEmojiPickerPosition: reactions.fullEmojiPickerPosition,
    setFullEmojiPickerPosition: reactions.setFullEmojiPickerPosition,
    messageIdForFullEmojiPickerRef: reactions.messageIdForFullEmojiPickerRef,
    isPlusMenuOpen: composer.isPlusMenuOpen,
    setIsPlusMenuOpen: composer.setIsPlusMenuOpen,
    isSearchActive: search.isSearchActive,
    setChatSearchQuery: search.setChatSearchQuery,
    setActiveSearchQuery: search.setActiveSearchQuery,
    handleCloseSearch: search.handleCloseSearch,
    mediaGallery: media.mediaGallery,
    closeMediaGallery: media.closeMediaGallery,
    overlayGuardPushed,
  });

  // Hide global home button
  useEffect(() => {
    document.body.classList.add('hide-global-home-btn');
    return () => {
      document.body.classList.remove('hide-global-home-btn');
    };
  }, []);

  // Exit select mode on Escape when no higher-priority modal or overlay is open
  useEffect(() => {
    if (!selection.isSelectModeActive) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (
        selection.isDeleteConfirmationVisible ||
        selection.isReportModalVisible ||
        Boolean(reactions.fullEmojiPickerPosition) ||
        Boolean(reactions.reactionPickerData) ||
        Boolean(reactions.reactionsPopup) ||
        Boolean(media.lightboxUrl) ||
        media.showFilePreview ||
        media.showGifPicker ||
        Boolean(media.mediaGallery) ||
        Boolean(composer.emojiPickerPosition)
      ) {
        return;
      }
      e.preventDefault();
      selection.handleCancelSelectMode();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [
    selection.isSelectModeActive,
    selection.isDeleteConfirmationVisible,
    selection.isReportModalVisible,
    selection.handleCancelSelectMode,
    reactions.fullEmojiPickerPosition,
    reactions.reactionPickerData,
    reactions.reactionsPopup,
    media.lightboxUrl,
    media.showFilePreview,
    media.showGifPicker,
    media.mediaGallery,
    composer.emojiPickerPosition,
  ]);

  // Close User List if switching to mobile view
  useEffect(() => {
    if (viewport.isMobileView || !userContext?.profile) {
      setIsUserListVisible(false);
    }
  }, [viewport.isMobileView, userContext?.profile]);

  // Automatically close virtual keyboard whenever side panel opens
  useEffect(() => {
    if (!isUserListVisible || typeof document === 'undefined') return;
    const active = document.activeElement;
    if (
      active instanceof HTMLElement &&
      (active === messageInputRef.current ||
        active.tagName === 'TEXTAREA' ||
        active.tagName === 'INPUT' ||
        active.isContentEditable)
    ) {
      active.blur();
    }
    messageInputRef.current?.blur();
  }, [isUserListVisible]);

  // Automatically close side panel whenever the chat input opens the virtual keyboard (e.g., quoting/replying),
  // using document-level focusin so it survives composer remounts (such as entering/exiting select mode).
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const handleComposerFocusCloseSidebar = (e: FocusEvent) => {
      const target = e.target;
      if (
        target instanceof HTMLElement &&
        (target === messageInputRef.current || target.id === 'chat-message-input')
      ) {
        setIsUserListVisible(false);
      }
    };
    document.addEventListener('focusin', handleComposerFocusCloseSidebar);
    return () => {
      document.removeEventListener('focusin', handleComposerFocusCloseSidebar);
    };
  }, [messageInputRef]);

  // Auto-scroll when new messages arrive
  useEffect(() => {
    const currentLength = msgs.messages.length;
    const currentLastId = currentLength > 0 ? msgs.messages[currentLength - 1].id : null;
    const prevSnapshot = msgs.messageTailSnapshotRef.current;

    if (!msgs.historyLoaded) {
      msgs.messageTailSnapshotRef.current = { length: currentLength, lastId: currentLastId };
      return;
    }

    const isNewTailMessage =
      !msgs.hasMoreNewerMessages &&
      !viewport.quoteJumpLockRef.current &&
      !nav.isLocatingMessage &&
      currentLength > 0 &&
      prevSnapshot.length > 0 &&
      currentLastId !== prevSnapshot.lastId &&
      (currentLength === prevSnapshot.length + 1 ||
        (currentLength === prevSnapshot.length && currentLength >= MAX_MESSAGES_WINDOW));

    if (isNewTailMessage) {
      const newestMsg = currentLength > 0 ? msgs.messages[currentLength - 1] : null;
      const isSentByMe = Boolean(newestMsg?.userId && newestMsg.userId === userIdRef.current);
      const wasAtBottom = viewport.isAtBottomRef.current;

      // Only auto-scroll to bottom if a new message was appended to the tail AND (it was sent by me OR user was already at bottom)
      if ((isSentByMe || wasAtBottom) && !viewport.shouldSuppressProgrammaticScroll()) {
        viewport.forceScrollToBottomAsync(false);
      }
    }

    msgs.messageTailSnapshotRef.current = { length: currentLength, lastId: currentLastId };
  }, [
    msgs.hasMoreNewerMessages,
    msgs.historyLoaded,
    msgs.messages,
    msgs.messageTailSnapshotRef,
    nav.isLocatingMessage,
    userIdRef,
    viewport.forceScrollToBottomAsync,
    viewport.isAtBottomRef,
    viewport.quoteJumpLockRef,
    viewport.shouldSuppressProgrammaticScroll,
  ]);

  // Initial scroll to bottom
  useLayoutEffect(() => {
    if (
      msgs.messages.length > 0 &&
      (!viewport.hasInitialScrolled.current || !viewport.initialHistoryBottomStabilized.current)
    ) {
      if (viewport.suppressInitialBottomPinRef.current) return;
      viewport.hasInitialScrolled.current = true;
      const scroller = chatContainerRef.current;
      if (scroller) {
        scroller.scrollTop = scroller.scrollHeight;
        viewport.isAtBottomRef.current = true;
      }
    }
  }, [
    msgs.messages,
    msgs.historySessionId,
    viewport.hasInitialScrolled,
    viewport.initialHistoryBottomStabilized,
    viewport.suppressInitialBottomPinRef,
  ]);

  useEffect(() => {
    if (!msgs.historyLoaded || msgs.messages.length === 0) return;
    viewport.initialHistoryBottomStabilized.current = false;
    viewport.suppressInitialBottomPinRef.current = false;

    const pinToBottom = () => {
      if (viewport.shouldSuppressProgrammaticScroll()) return;
      if (viewport.suppressInitialBottomPinRef.current) return;
      const el = chatContainerRef.current;
      if (el) {
        el.scrollTop = el.scrollHeight;
        viewport.isAtBottomRef.current = true;
        viewport.lastAtBottomStateRef.current = true;
        viewport.setIsScrollToBottomVisible(false);
      }
    };

    pinToBottom();

    let lastScrollHeight = chatContainerRef.current?.scrollHeight || 0;
    let resizeObserver: ResizeObserver | null = null;

    const setupObserver = () => {
      const el = chatContainerRef.current;
      if (el && !resizeObserver && typeof ResizeObserver !== 'undefined') {
        try {
          resizeObserver = new ResizeObserver(() => {
            if (chatContainerRef.current && chatContainerRef.current.scrollHeight !== lastScrollHeight) {
              lastScrollHeight = chatContainerRef.current.scrollHeight;
              pinToBottom();
            }
          });
          resizeObserver.observe(el);
        } catch (_) {}
      }
    };

    setupObserver();

    // Multi-interval stabilization: keeps the list pinned to bottom
    // as images, avatars, emojis, and media elements load/render.
    const delays = [20, 60, 120, 250, 450, 750, 1100, 1600];
    const timers = delays.map((delay) =>
      window.setTimeout(() => {
        setupObserver();
        pinToBottom();
      }, delay)
    );

    const finalizeTimer = window.setTimeout(() => {
      pinToBottom();
      viewport.initialHistoryBottomStabilized.current = true;
    }, 1900);

    return () => {
      timers.forEach(window.clearTimeout);
      window.clearTimeout(finalizeTimer);
      resizeObserver?.disconnect();
    };
  }, [
    msgs.historySessionId,
    msgs.historyLoaded,
    viewport.shouldSuppressProgrammaticScroll,
  ]);

  // Scroll anchor / metrics correction
  useLayoutEffect(() => {
    if (chatContainerRef.current) {
      const scroller = chatContainerRef.current;
      let anchored = false;
      if (msgs.scrollAnchorRef.current) {
        const { id, top: beforeTop } = msgs.scrollAnchorRef.current;
        msgs.scrollAnchorRef.current = null;
        const el = findMessageElement(id);
        if (el) {
          const afterTop = el.getBoundingClientRect().top;
          const diff = afterTop - beforeTop;
          if (diff !== 0) {
            scroller.scrollTop += diff;
          }
          anchored = true;
        }
      }

      if (!anchored && msgs.previousScrollMetricsRef.current) {
        const metrics = msgs.previousScrollMetricsRef.current;
        msgs.previousScrollMetricsRef.current = null;
        const heightDiff = scroller.scrollHeight - metrics.height;
        if (heightDiff > 0) {
          scroller.scrollTop = metrics.top + heightDiff;
        }
      } else if (anchored) {
        msgs.previousScrollMetricsRef.current = null;
      }
    }
  }, [msgs.messages, msgs.previousScrollMetricsRef, msgs.scrollAnchorRef]);

  const selectedMessageIds = useMemo(
    () => (selection.isSelectModeActive ? new Set(selection.selectedMessages) : EMPTY_SELECTED_MESSAGE_IDS),
    [selection.isSelectModeActive, selection.selectedMessages]
  );
  const loadedMediaMessageSet = useMemo(() => new Set(media.loadedMediaMessageIds), [media.loadedMediaMessageIds]);

  const selectedMessage =
    search.filteredMessages.find((msg) => msg.id === selection.selectedMessages[0]) ||
    msgs.messages.find((msg) => msg.id === selection.selectedMessages[0]);

  const canEditSelectedMessage =
    selection.selectedMessages.length === 1 &&
    Boolean(selectedMessage) &&
    canEditMessage(selectedMessage, userIdRef.current);

  const selectedMediaMessages = useMemo(() => {
    if (selection.selectedMessages.length === 0) return [];
    const pool = new Map<string, Message>();
    msgs.messages.forEach((m) => pool.set(m.id, m));
    search.filteredMessages.forEach((m) => pool.set(m.id, m));
    const result: Message[] = [];
    selection.selectedMessages.forEach((id) => {
      const m = pool.get(id);
      if (m && !m.isDeleted && Boolean(m.url)) {
        result.push(m);
      }
    });
    return result;
  }, [selection.selectedMessages, msgs.messages, search.filteredMessages]);

  const handleDownloadSelectedMedia = useCallback(() => {
    if (selectedMediaMessages.length === 0) return;
    if (selectedMediaMessages.length === 1) {
      const m = selectedMediaMessages[0];
      if (!m.url) return;
      const isAudio = isAudioMedia(m);
      const isVideo = isVideoMedia(m);
      const fallbackName = m.originalName || (isAudio ? 'voice-message.mp3' : isVideo ? 'video.mp4' : 'media.jpg');
      void downloadFile(m.url, fallbackName, undefined, undefined, !isVideo && !isAudio);
    } else {
      const albumKey = selectedMediaMessages[0]?.id || 'selected_album';
      void albumDownloadManager.startDownload(albumKey, selectedMediaMessages);
    }
    selection.handleCancelSelectMode();
  }, [selectedMediaMessages, selection]);

  const hasNewMessagesIndicator = viewport.newMessagesWhileScrolledUp > 0;
  const newMessagesIndicatorLabel =
    viewport.newMessagesWhileScrolledUp > 99 ? '99+' : String(viewport.newMessagesWhileScrolledUp);
  const scrollToLatestLabel = hasNewMessagesIndicator
    ? `Scroll to latest messages (${viewport.newMessagesWhileScrolledUp} new)`
    : 'Scroll to latest messages';
  const scrollToLatestTitle = hasNewMessagesIndicator
    ? `${newMessagesIndicatorLabel} new message${viewport.newMessagesWhileScrolledUp === 1 ? '' : 's'}`
    : 'Scroll to latest messages';

  const handleJumpToNextPinned = useCallback(async () => {
    const activePins = (msgs.pinnedMessages || []).filter(
      (m: any) => m && !m.isDeleted && !m.vanished && m.text !== 'This message has been deleted by an admin.'
    );
    if (msgs.isJumpingToPinned || activePins.length === 0) return;
    viewport.setNewMessagesWhileScrolledUp(0);
    if (search.activeSearchQuery) {
      search.resetSearch();
    }
    const safeIndex = msgs.currentPinnedIndex >= activePins.length ? 0 : msgs.currentPinnedIndex;
    const currentMsg = activePins[safeIndex];
    if (currentMsg) {
      msgs.setIsJumpingToPinned(true);
      try {
        await nav.scrollToMessage(
          currentMsg.id || currentMsg._id || currentMsg.messageId,
          undefined,
          'auto',
          true,
          currentMsg
        );
      } finally {
        msgs.setIsJumpingToPinned(false);
        msgs.setCurrentPinnedIndex(() => {
          if (activePins.length <= 1) return 0;
          return (safeIndex + 1) % activePins.length;
        });
      }
    } else {
      msgs.setCurrentPinnedIndex(0);
    }
  }, [msgs, nav, search, viewport]);

  const handleMessagesContainerScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    recordChatScroll();
    const target = e.target as HTMLDivElement;
    if (reactions.reactionPickerData && reactions.scrollAtReactionPickerRef.current !== null) {
      if (Math.abs(target.scrollTop - reactions.scrollAtReactionPickerRef.current) > 20) {
        reactions.setReactionPickerData(null);
      }
    }
    if (
      msgs.historyLoaded &&
      viewport.hasInitialScrolled.current &&
      viewport.initialHistoryBottomStabilized.current &&
      target.scrollTop < 2500 &&
      !msgs.isLoadingOlderRef.current &&
      msgs.hasMoreOlderMessages &&
      !search.suppressOlderMessageLoadRef.current
    ) {
      msgs.loadOlderMessages();
    }
    const distanceFromBottom = target.scrollHeight - (target.scrollTop + target.clientHeight);
    if (
      distanceFromBottom < NEWER_LOAD_TRIGGER_PX &&
      !msgs.isLoadingNewerRef.current &&
      msgs.hasMoreNewerMessagesRef.current
    ) {
      msgs.loadNewerMessages();
    }
    const atBottom = distanceFromBottom <= IS_AT_BOTTOM_THRESHOLD_PX;
    viewport.handleAtBottomStateChange(atBottom);
  }, [msgs, reactions, search, selection, viewport]);

  return {
    userContext,
    navigate,
    tempToken,
    roomId,
    isDark,
    toggleTheme,
    isBrowserOnline,
    isUserListVisible,
    setIsUserListVisible,
    userIdRef,
    chatContainerRef,
    messageInputRef,
    inputOverlayRef,
    fullEmojiPickerRef,
    inputMessage: '',
    inputMessageRef,
    subscribeInputMessage,
    getInputMessageSnapshot,
    setInputMessage,
    ws,
    overlayGuardPushed,
    viewport,
    audio,
    msgs,
    reactions,
    selection,
    search,
    nav,
    media,
    socket,
    composer,
    selectedMessageIds,
    loadedMediaMessageSet,
    selectedMessage,
    selectedMediaMessages,
    handleDownloadSelectedMedia,
    canEditSelectedMessage,
    hasNewMessagesIndicator,
    newMessagesIndicatorLabel,
    scrollToLatestLabel,
    scrollToLatestTitle,
    handleJumpToNextPinned,
    handleMessagesContainerScroll,
    isDisplacedByOtherTab: tabLock.isDisplacedByOtherTab,
    handleClaimTabHere: tabLock.claimHere,
  };
}

export type ChatController = ReturnType<typeof useChatController>;
