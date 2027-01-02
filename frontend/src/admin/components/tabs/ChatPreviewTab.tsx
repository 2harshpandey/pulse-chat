import { useState, useEffect, useRef, useCallback, useMemo, type CSSProperties } from 'react';
import styled, { keyframes } from 'styled-components';
import type { AdminController } from '../../hooks';
import { MessagesList } from '../../../chat/components/MessagesList';
import { getMessageElementId, sanitizeMediaUrl } from '../../../chat/utils';
import {
  DEFAULT_CHAT_FONT_ID,
  ensureChatFontLoaded,
  getChatFontCssVars,
  sanitizeChatFontBoolean,
  sanitizeChatFontId,
  type ChatFontId,
} from '../../../shared/chatFonts';
import type { Message } from '../../../chat/types';
import {
  MessagesHeaderRow,
  MessagesHeaderTitleGroup,
  MessagesCountBadge,
  MessagesToolbar,
  ToolbarButton,
  Badge,
} from '../../AdminStyledComponents';

const PREVIEW_OBSERVER_ID = '__admin_preview__';
const PAGE_LIMIT = 100;

const NOOP = () => {};
const NOOP_ASYNC = async () => {};

const fadeInSoft = keyframes`
  from { opacity: 0; transform: translateY(6px); }
  to { opacity: 1; transform: translateY(0); }
`;

const spin = keyframes`
  to { transform: rotate(360deg); }
`;

const skeletonPulse = keyframes`
  0%, 100% { opacity: 0.45; }
  50% { opacity: 0.85; }
`;

const PreviewRoot = styled.div`
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  gap: 0.65rem;
`;

const PreviewSubtitle = styled.p`
  margin: 0;
  font-size: 0.84rem;
  color: var(--text-secondary);
  line-height: 1.4;
`;

const PreviewViewport = styled.div`
  position: relative;
  flex: 1;
  min-height: 360px;
  max-height: 68vh;
  display: flex;
  flex-direction: column;
  border-radius: 12px;
  border: 1px solid var(--border-secondary);
  background: var(--bg-primary);
  overflow: hidden;
  animation: ${fadeInSoft} 0.22s cubic-bezier(0.16, 1, 0.3, 1);

  @media (max-width: 768px) {
    min-height: 340px;
    max-height: 65vh;
  }

  @media (prefers-reduced-motion: reduce) {
    animation: none;
  }
`;

const PreviewScrollArea = styled.div`
  flex: 1;
  overflow-y: auto;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
  padding: 0.75rem 1rem 1rem;
  display: flex;
  flex-direction: column;

  @media (max-width: 600px) {
    padding: 0.6rem 0.65rem 0.9rem;
  }
`;

const LoadOlderRow = styled.div`
  display: flex;
  justify-content: center;
  padding: 0.35rem 0 0.75rem;
`;

const LoadOlderButton = styled.button`
  padding: 0.4rem 0.95rem;
  border-radius: 999px;
  border: 1px solid var(--border-secondary);
  background: var(--bg-elevated);
  color: var(--text-primary);
  font-size: 0.8rem;
  font-weight: 600;
  cursor: pointer;
  transition: transform 0.16s ease, opacity 0.16s ease;

  &:hover:not(:disabled) {
    transform: translateY(-1px);
  }
  &:active:not(:disabled) {
    transform: translateY(0) scale(0.98);
  }
  &:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }

  @media (prefers-reduced-motion: reduce) {
    transition: none;
  }
`;

const CenteredState = styled.div`
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.6rem;
  padding: 2rem 1rem;
  text-align: center;
  color: var(--text-secondary);
`;

const ErrorBanner = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  flex-wrap: wrap;
  padding: 0.7rem 0.9rem;
  border-radius: 10px;
  border: 1px solid rgba(239, 68, 68, 0.35);
  background: rgba(239, 68, 68, 0.1);
  color: #f87171;
  font-size: 0.85rem;

  [data-theme='light'] & {
    color: #b91c1c;
    background: rgba(239, 68, 68, 0.08);
  }
`;

const SkeletonWrap = styled.div`
  display: flex;
  flex-direction: column;
  gap: 0.9rem;
  padding: 0.75rem 0.25rem;
`;

const SkeletonBubble = styled.div<{ $width: string; $height: string }>`
  width: ${(p) => p.$width};
  max-width: 85%;
  height: ${(p) => p.$height};
  border-radius: 14px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-secondary);
  animation: ${skeletonPulse} 1.3s ease-in-out infinite;

  @media (prefers-reduced-motion: reduce) {
    animation: none;
  }
`;

const SpinnerIcon = styled.svg<{ $spinning: boolean }>`
  animation: ${(p) => (p.$spinning ? spin : 'none')} 0.8s linear infinite;

  @media (prefers-reduced-motion: reduce) {
    animation: none;
  }
`;

const LightboxBackdrop = styled.div`
  position: fixed;
  inset: 0;
  z-index: 1200;
  background: rgba(0, 0, 0, 0.82);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 1.5rem;
  animation: ${fadeInSoft} 0.16s ease-out;

  @media (prefers-reduced-motion: reduce) {
    animation: none;
  }
`;

const LightboxImage = styled.img`
  max-width: 100%;
  max-height: 88vh;
  border-radius: 10px;
  object-fit: contain;
  box-shadow: 0 20px 50px rgba(0, 0, 0, 0.5);
`;

const LightboxCloseBtn = styled.button`
  position: fixed;
  top: 1rem;
  right: 1rem;
  width: 38px;
  height: 38px;
  border-radius: 50%;
  border: 1px solid rgba(255, 255, 255, 0.22);
  background: rgba(15, 23, 42, 0.72);
  color: #f8fafc;
  font-size: 1.35rem;
  line-height: 1;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: transform 0.15s ease, opacity 0.15s ease;

  &:hover {
    transform: scale(1.06);
  }
  &:focus-visible {
    outline: 2px solid var(--accent-blue);
    outline-offset: 2px;
  }

  @media (prefers-reduced-motion: reduce) {
    transition: none;
  }
`;

const normalizePreviewMessages = (raw: unknown): Message[] => {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const result: Message[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const msg = item as Message;
    const id = typeof msg.id === 'string' ? msg.id : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    result.push(msg);
  }
  return result;
};

export interface ChatPreviewTabProps {
  admin: AdminController;
}

export function ChatPreviewTab({ admin }: ChatPreviewTabProps) {
  const { apiUrl, apiHeaders, roomId } = admin;
  const [messages, setMessages] = useState<Message[]>([]);
  const [pinnedMessages, setPinnedMessages] = useState<Array<{ id: string }>>([]);
  const [chatFont, setChatFont] = useState<ChatFontId>(DEFAULT_CHAT_FONT_ID);
  const [chatFontBold, setChatFontBold] = useState(false);
  const [chatFontItalic, setChatFontItalic] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [oldestCursor, setOldestCursor] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingOlder, setIsLoadingOlder] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [isMobileView, setIsMobileView] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth <= 768 : false
  );

  const scrollAreaRef = useRef<HTMLDivElement>(null);
  const deleteMenuRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);
  const highlightTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = () => setIsMobileView(window.innerWidth <= 768);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    if (!lightboxUrl) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setLightboxUrl(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxUrl]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
      }
    };
  }, []);

  const fetchPreview = useCallback(
    async (mode: 'initial' | 'refresh' | 'older') => {
      const seq = ++requestSeqRef.current;
      if (mode !== 'older') {
        abortRef.current?.abort();
      }
      const controller = new AbortController();
      abortRef.current = controller;

      const cursorToUse = mode === 'older' ? oldestCursor : null;
      if (mode === 'older' && !cursorToUse) return;

      if (mode === 'initial') {
        setIsLoading(true);
        setError(null);
      } else if (mode === 'refresh') {
        setIsRefreshing(true);
        setError(null);
      } else {
        setIsLoadingOlder(true);
        setError(null);
      }

      const prevScrollHeight = scrollAreaRef.current?.scrollHeight ?? 0;
      const prevScrollTop = scrollAreaRef.current?.scrollTop ?? 0;

      try {
        const params = new URLSearchParams({ limit: String(PAGE_LIMIT) });
        if (cursorToUse) params.set('before', cursorToUse);

        const res = await fetch(`${apiUrl}/api/admin/chat-preview?${params.toString()}`, {
          headers: apiHeaders(),
          signal: controller.signal,
        });

        if (seq !== requestSeqRef.current) return;

        if (!res.ok) {
          let errMsg = `Failed to load chat preview (${res.status}).`;
          try {
            const payload = await res.json();
            if (payload && typeof payload.error === 'string' && payload.error.trim()) {
              errMsg = payload.error.trim();
            }
          } catch {}
          setError(errMsg);
          return;
        }

        const data = await res.json();
        if (seq !== requestSeqRef.current) return;

        const incoming = normalizePreviewMessages(data?.messages);
        const nextHasMore = Boolean(data?.hasMore);
        const nextCursor = typeof data?.oldestCursor === 'string' ? data.oldestCursor : null;
        const nextPinned = Array.isArray(data?.pinnedMessages)
          ? data.pinnedMessages.filter((p: any) => p && typeof p.id === 'string' && p.id)
          : [];
        if (data?.chatFont !== undefined) {
          const safeFont = sanitizeChatFontId(data.chatFont);
          setChatFont(safeFont);
          ensureChatFontLoaded(safeFont);
        }
        if (typeof data?.chatFontBold === 'boolean') {
          setChatFontBold(sanitizeChatFontBoolean(data.chatFontBold));
        }
        if (typeof data?.chatFontItalic === 'boolean') {
          setChatFontItalic(sanitizeChatFontBoolean(data.chatFontItalic));
        }

        if (mode === 'older') {
          setMessages((prev) => {
            const existingIds = new Set(prev.map((m) => m.id));
            const uniqueOlder = incoming.filter((m) => !existingIds.has(m.id));
            return [...uniqueOlder, ...prev];
          });
          setHasMore(nextHasMore);
          setOldestCursor(nextCursor);
          setPinnedMessages(nextPinned);
          requestAnimationFrame(() => {
            const el = scrollAreaRef.current;
            if (el) {
              el.scrollTop = prevScrollTop + (el.scrollHeight - prevScrollHeight);
            }
          });
        } else {
          setMessages(incoming);
          setHasMore(nextHasMore);
          setOldestCursor(nextCursor);
          setPinnedMessages(nextPinned);
          requestAnimationFrame(() => {
            const el = scrollAreaRef.current;
            if (el) {
              el.scrollTop = el.scrollHeight;
            }
          });
        }
      } catch (err: any) {
        if (err?.name === 'AbortError' || seq !== requestSeqRef.current) return;
        setError('Unable to load chat preview. Check your connection and try again.');
      } finally {
        if (seq === requestSeqRef.current) {
          setIsLoading(false);
          setIsRefreshing(false);
          setIsLoadingOlder(false);
        }
      }
    },
    [apiUrl, apiHeaders, oldestCursor]
  );

  // Reset and load fresh whenever room changes
  useEffect(() => {
    setMessages([]);
    setPinnedMessages([]);
    setChatFont(DEFAULT_CHAT_FONT_ID);
    setChatFontBold(false);
    setChatFontItalic(false);
    setHasMore(false);
    setOldestCursor(null);
    setLightboxUrl(null);
    void fetchPreview('initial');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomId]);

  const loadedMediaMessageSet = useMemo(() => {
    const ids = new Set<string>();
    for (const msg of messages) {
      if (!msg.isDeleted && msg.url && msg.id) {
        ids.add(msg.id);
      }
    }
    return ids;
  }, [messages]);

  const emptySelectedSet = useMemo(() => new Set<string>(), []);
  const emptyMediaProgress = useMemo(() => ({}), []);
  const emptyMediaSrc = useMemo(() => ({}), []);
  const emptySelectedArr = useMemo<string[]>(() => [], []);

  const handleOpenLightbox = useCallback((url: string) => {
    const safeUrl = sanitizeMediaUrl(url);
    if (safeUrl) setLightboxUrl(safeUrl);
  }, []);

  const handleOpenMediaGallery = useCallback(
    (items: Message[], initialIndex: number) => {
      const target = items[initialIndex] || items[0];
      if (!target?.url) return;
      const safeUrl = sanitizeMediaUrl(target.url);
      if (safeUrl) {
        if (target.type === 'video' || /\.(mp4|webm|mov)($|\?)/i.test(safeUrl)) {
          window.open(safeUrl, '_blank', 'noopener,noreferrer');
        } else {
          setLightboxUrl(safeUrl);
        }
      }
    },
    []
  );

  const handleScrollToMessage = useCallback((targetId: string) => {
    const container = scrollAreaRef.current;
    if (!container || !targetId) return;
    const domId = getMessageElementId(targetId);
    if (!domId) return;
    const el = (typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
      ? container.querySelector(`#${CSS.escape(domId)}`)
      : Array.from(container.querySelectorAll('[id]')).find((node) => node.id === domId)) as HTMLElement | null;
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.remove('quote-jump-highlight');
    void el.offsetWidth;
    el.classList.add('quote-jump-highlight');
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
    }
    highlightTimerRef.current = window.setTimeout(() => {
      el.classList.remove('quote-jump-highlight');
    }, 1300);
  }, []);

  const busy = isLoading || isRefreshing || isLoadingOlder;

  return (
    <PreviewRoot>
      <MessagesHeaderRow>
        <MessagesHeaderTitleGroup>
          <h2>Chat Preview</h2>
          <Badge $color="blue">Read-only</Badge>
          {!isLoading && (
            <MessagesCountBadge>
              {messages.length} {messages.length === 1 ? 'message' : 'messages'}
            </MessagesCountBadge>
          )}
        </MessagesHeaderTitleGroup>

        <MessagesToolbar>
          <ToolbarButton
            type="button"
            $variant="primary"
            disabled={busy}
            onClick={() => void fetchPreview('refresh')}
            title="Refresh chat preview"
          >
            <SpinnerIcon
              $spinning={isRefreshing}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <polyline points="23 4 23 10 17 10" />
              <polyline points="1 20 1 14 7 14" />
              <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
            </SpinnerIcon>
            <span>{isRefreshing ? 'Refreshing...' : 'Refresh'}</span>
          </ToolbarButton>
        </MessagesToolbar>
      </MessagesHeaderRow>

      <PreviewSubtitle>
        Exact read-only view of how messages render in <strong>{roomId}</strong>. Opening this creates no temp link, user record, join notice, or audit log.
      </PreviewSubtitle>

      {error && (
        <ErrorBanner role="alert">
          <span>{error}</span>
          <LoadOlderButton type="button" disabled={busy} onClick={() => void fetchPreview('refresh')}>
            Retry
          </LoadOlderButton>
        </ErrorBanner>
      )}

      <PreviewViewport
        data-testid="admin-chat-preview"
        style={getChatFontCssVars(chatFont, chatFontBold, chatFontItalic) as CSSProperties}
      >
        <PreviewScrollArea ref={scrollAreaRef}>
          {isLoading ? (
            <SkeletonWrap aria-label="Loading chat preview" role="status">
              <SkeletonBubble $width="52%" $height="48px" />
              <SkeletonBubble $width="64%" $height="76px" />
              <SkeletonBubble $width="40%" $height="44px" />
            </SkeletonWrap>
          ) : messages.length === 0 ? (
            <CenteredState>
              <svg
                width="36"
                height="36"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                style={{ opacity: 0.6 }}
              >
                <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
              </svg>
              <span>No messages in this room yet.</span>
            </CenteredState>
          ) : (
            <>
              {hasMore && (
                <LoadOlderRow>
                  <LoadOlderButton
                    type="button"
                    disabled={isLoadingOlder}
                    onClick={() => void fetchPreview('older')}
                  >
                    {isLoadingOlder ? 'Loading...' : 'Load older messages'}
                  </LoadOlderButton>
                </LoadOlderRow>
              )}
              <MessagesList
                historyLoaded={true}
                messages={messages}
                pinnedMessages={pinnedMessages}
                currentUserId={PREVIEW_OBSERVER_ID}
                handleSetReply={NOOP}
                handleReact={NOOP}
                handleOpenDeleteMenu={NOOP}
                openLightbox={handleOpenLightbox}
                openMediaGallery={handleOpenMediaGallery}
                loadedMediaMessageSet={loadedMediaMessageSet}
                onRequestMediaLoad={NOOP}
                mediaLoadProgressById={emptyMediaProgress}
                loadedMediaSrcById={emptyMediaSrc}
                onRequestDownload={NOOP}
                handleResumeUpload={NOOP}
                handleCancelUpload={NOOP}
                activeDeleteMenu={null}
                deleteMenuRef={deleteMenuRef}
                deleteForMe={NOOP}
                deleteForEveryone={NOOP}
                scrollToMessage={handleScrollToMessage}
                isSelectModeActive={false}
                selectedMessageIds={emptySelectedSet}
                handleToggleSelectMessage={NOOP}
                setActiveDeleteMenu={NOOP}
                handleCopy={NOOP_ASYNC}
                handleOpenReport={NOOP}
                handleStartEdit={NOOP}
                handleCancelSelectMode={NOOP}
                isMobileView={isMobileView}
                selectedMessages={emptySelectedArr}
                onOpenReactionPicker={NOOP}
                setReactionsPopup={NOOP}
                handleOpenFullEmojiPicker={NOOP}
                reactionPickerData={null}
                editingMessageId={null}
                handleSetEditingMessageId={NOOP}
                handleCancelEdit={NOOP}
                onVideoFullscreenEnter={NOOP}
                readOnly={true}
              />
            </>
          )}
        </PreviewScrollArea>
      </PreviewViewport>

      {lightboxUrl && (
        <LightboxBackdrop
          role="dialog"
          aria-modal="true"
          aria-label="Image preview"
          onClick={() => setLightboxUrl(null)}
        >
          <LightboxCloseBtn
            type="button"
            aria-label="Close image preview"
            onClick={() => setLightboxUrl(null)}
          >
            &times;
          </LightboxCloseBtn>
          <LightboxImage
            src={lightboxUrl}
            alt="Chat media preview"
            onClick={(e) => e.stopPropagation()}
          />
        </LightboxBackdrop>
      )}
    </PreviewRoot>
  );
}
