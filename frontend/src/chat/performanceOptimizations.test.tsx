import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';
import { VideoPlayer } from './VideoPlayer';
import { LinkPreview } from './LinkPreview';
import { linkPreviewCache, linkPreviewInFlight } from './linkPreviewState';
import { ChatFooter } from './components/ChatFooter';
import { __resetViewportObserverForTests } from './utils/viewportObserver';

describe('Performance & Resource Offloading Guards', () => {
  const originalIO = globalThis.IntersectionObserver;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    __resetViewportObserverForTests();
    linkPreviewCache.clear();
    linkPreviewInFlight.clear();
  });

  afterEach(() => {
    __resetViewportObserverForTests();
    globalThis.IntersectionObserver = originalIO;
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('VideoPlayer detaches off-screen <video src> cleanly and restores it near viewport without errors', () => {
    const observers: Array<{
      cb: IntersectionObserverCallback;
      options?: IntersectionObserverInit;
      targets: Element[];
    }> = [];

    globalThis.IntersectionObserver = class {
      private record: { cb: IntersectionObserverCallback; options?: IntersectionObserverInit; targets: Element[] };
      constructor(cb: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        this.record = { cb, options, targets: [] };
        observers.push(this.record);
      }
      observe = vi.fn((el: Element) => {
        this.record.targets.push(el);
      });
      unobserve = vi.fn();
      disconnect = vi.fn();
    } as unknown as typeof IntersectionObserver;

    const { container } = render(
      <VideoPlayer src="https://cdn.example.com/demo-clip.mp4" />
    );
    const videoEl = container.querySelector('video') as HTMLVideoElement;
    expect(videoEl).toBeTruthy();
    expect(videoEl.getAttribute('src')).toBe('https://cdn.example.com/demo-clip.mp4');
    expect(videoEl.getAttribute('preload')).toBe('metadata');

    // Near-viewport observer uses 650px rootMargin; strict observer uses 0px
    const nearObserver = observers.find((o) => o.options?.rootMargin === '650px 0px');
    expect(nearObserver).toBeDefined();

    const loadSpy = vi.spyOn(videoEl, 'load').mockImplementation(() => {});

    // Scroll far off-screen -> source detaches and preload switches to none without showing error UI
    act(() => {
      nearObserver!.cb(
        [{ target: nearObserver!.targets[0], isIntersecting: false } as IntersectionObserverEntry],
        {} as IntersectionObserver
      );
    });

    expect(videoEl.getAttribute('src')).toBeNull();
    expect(videoEl.getAttribute('preload')).toBe('none');
    expect(loadSpy).toHaveBeenCalled();
    expect(screen.queryByText('Video unavailable')).toBeNull();

    // Scroll back near viewport -> source and preload="metadata" are cleanly restored
    act(() => {
      nearObserver!.cb(
        [{ target: nearObserver!.targets[0], isIntersecting: true } as IntersectionObserverEntry],
        {} as IntersectionObserver
      );
    });

    expect(videoEl.getAttribute('src')).toBe('https://cdn.example.com/demo-clip.mp4');
    expect(videoEl.getAttribute('preload')).toBe('metadata');
  });

  it('LinkPreview defers uncached fetch until near viewport and marks thumbnail lazy/async', async () => {
    const observers: Array<{
      cb: IntersectionObserverCallback;
      targets: Element[];
    }> = [];

    globalThis.IntersectionObserver = class {
      private record: { cb: IntersectionObserverCallback; targets: Element[] };
      constructor(cb: IntersectionObserverCallback) {
        this.record = { cb, targets: [] };
        observers.push(this.record);
      }
      observe = vi.fn((el: Element) => {
        this.record.targets.push(el);
      });
      unobserve = vi.fn();
      disconnect = vi.fn();
    } as unknown as typeof IntersectionObserver;

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        hostname: 'example.com',
        siteName: 'Example',
        title: 'Example Page',
        description: 'Fast lazy preview',
        favicon: 'https://example.com/favicon.ico',
      }),
    });
    globalThis.fetch = fetchMock as any;

    const { container } = render(
      <LinkPreview url="https://example.com/article" sender="other" roomId="room-lazy" />
    );

    // Off-screen before observer fires -> no metadata fetch yet
    expect(fetchMock).not.toHaveBeenCalled();

    // Enter near viewport -> fetch fires and thumbnail img has lazy + async attributes
    await act(async () => {
      observers[0].cb(
        [{ target: observers[0].targets[0], isIntersecting: true } as IntersectionObserverEntry],
        {} as IntersectionObserver
      );
    });

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    await waitFor(() => {
      expect(screen.getByText('Example Page')).toBeDefined();
    });

    const img = container.querySelector('img');
    expect(img).toBeTruthy();
    expect(img?.getAttribute('loading')).toBe('lazy');
    expect(img?.getAttribute('decoding')).toBe('async');
  });

  it('ChatFooter receives keystrokes through subscribeInputMessage without requiring parent re-render', () => {
    let draftText = '';
    const listeners = new Set<() => void>();
    const subscribeInputMessage = (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    };
    const getInputMessageSnapshot = () => draftText;

    render(
      <ChatFooter
        isSelectModeActive={false}
        selectedMessages={[]}
        canEditSelectedMessage={false}
        isMobileView={false}
        currentUserId="me"
        onCancelSelectMode={vi.fn()}
        onStartEdit={vi.fn()}
        onCopyMessage={vi.fn()}
        onOpenReport={vi.fn()}
        onInitiateDelete={vi.fn()}
        editingMessageId={null}
        editingMessageOriginalText=""
        onCancelEdit={vi.fn()}
        replyingTo={null}
        onCancelReply={vi.fn()}
        onScrollToMessage={vi.fn()}
        stagedFile={null}
        onCancelStagedFile={vi.fn()}
        stagedFiles={[]}
        onCancelStagedFiles={vi.fn()}
        showFilePreview={false}
        stagedGif={null}
        onCancelStagedGif={vi.fn()}
        isPlusMenuOpen={false}
        onTogglePlusMenu={vi.fn()}
        isConnected={true}
        onFileChange={vi.fn()}
        onAddFilesChange={vi.fn()}
        onNotifyNativeFilePickerOpen={vi.fn()}
        normalizedOverlayMessage=""
        inputMessage=""
        subscribeInputMessage={subscribeInputMessage}
        getInputMessageSnapshot={getInputMessageSnapshot}
        onInputChange={vi.fn()}
        onInputKeyDown={vi.fn()}
        onPaste={vi.fn()}
        onSyncInputOverlayScroll={vi.fn()}
        onSendMessage={vi.fn()}
        isEmojiPickerOpen={false}
        onEmojiClick={vi.fn()}
        isDark={true}
      />
    );

    const textarea = screen.getByPlaceholderText('Type your message...') as HTMLTextAreaElement;
    expect(textarea.value).toBe('');
    expect(screen.getByLabelText('Record voice message')).toBeDefined();

    act(() => {
      draftText = 'Zero parent re-render draft';
      listeners.forEach((fn) => fn());
    });

    expect(textarea.value).toBe('Zero parent re-render draft');
    expect(screen.getByLabelText('Send message')).toBeDefined();
  });
});
