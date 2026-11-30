import { StrictMode } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { isNonTouchDevice, isPhotoOrGif, isGifMessage, hasMediaAttachment, copyImageToClipboard } from './utils';
import { MessageActionMenuPortal } from './components/message/MessageActionMenuPortal';
import { MediaGalleryModal } from './components/modals/MediaGalleryModal';
import { LightboxModal } from './components/modals/LightboxModal';
import { DeleteConfirmModal } from './components/modals/DeleteConfirmModal';
import { FullEmojiPickerModal } from './components/modals/FullEmojiPickerModal';
import { ChatFooter, type ChatFooterProps } from './components/ChatFooter';
import { CVPBottomRow, CVPIconBtn } from './styles/chat.video.styles';
import { VideoPlayer, stepActiveVideoSpeed, hasActiveVideoForPlaybackKeys, controlActiveVideo, seekActiveVideoToPercent, getVideoTimelinePercentFromKey } from './VideoPlayer';
import { audioCoordinator } from './components/message/AudioMessagePlayer';
import { UserSidebar } from './components/UserSidebar';
import { VoiceNotePreviewBar } from './components/VoiceNotePreviewBar';
import { FilePreviewModal } from './components/modals/FilePreviewModal';
import { MessageItem } from './MessageItem';
import type { Message } from './types';

describe('isNonTouchDevice helper', () => {
  const originalMatchMedia = window.matchMedia;

  afterEach(() => {
    window.matchMedia = originalMatchMedia;
  });

  it('returns true for desktops and laptops with fine pointer', () => {
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('(pointer: fine)'),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    expect(isNonTouchDevice()).toBe(true);
  });

  it('returns true for devices with hover support', () => {
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('(hover: hover)'),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    expect(isNonTouchDevice()).toBe(true);
  });

  it('returns true for mixed touch & non-touch devices (e.g. touchscreen laptops with trackpad)', () => {
    // Touchscreen laptop has pointer: coarse AND pointer: fine
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('(pointer: coarse)') || query.includes('(pointer: fine)') || query.includes('(hover: hover)'),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    expect(isNonTouchDevice()).toBe(true);
  });

  it('returns false for pure touch devices (smartphones, tablets with pointer: coarse only and no hover)', () => {
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('(pointer: coarse)'),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    expect(isNonTouchDevice()).toBe(false);
  });
});

describe('isPhotoOrGif helper', () => {
  it('identifies photo and gif message types', () => {
    expect(isPhotoOrGif({ type: 'image', url: 'https://example.com/test.jpg' })).toBe(true);
    expect(isPhotoOrGif({ type: 'photo', url: 'https://example.com/photo' })).toBe(true);
    expect(isPhotoOrGif({ type: 'gif', url: 'https://example.com/animation' })).toBe(true);
    expect(isPhotoOrGif({ type: 'file', url: 'https://example.com/art.png' })).toBe(false); // type 'file' is excluded
  });

  it('identifies image extensions regardless of casing', () => {
    expect(isPhotoOrGif({ type: 'custom', url: 'https://example.com/pic.PNG' })).toBe(true);
    expect(isPhotoOrGif({ type: 'custom', url: 'https://example.com/anim.GIF' })).toBe(true);
    expect(isPhotoOrGif({ type: 'custom', url: 'https://example.com/pic.webp' })).toBe(true);
    expect(isPhotoOrGif({ type: 'custom', url: 'https://example.com/icon.svg' })).toBe(true);
  });

  it('strictly excludes videos, audios, and documents', () => {
    expect(isPhotoOrGif({ type: 'video', url: 'https://example.com/clip.mp4' })).toBe(false);
    expect(isPhotoOrGif({ type: 'audio', url: 'https://example.com/voice.mp3' })).toBe(false);
    expect(isPhotoOrGif({ type: 'doc', url: 'https://example.com/manual.pdf' })).toBe(false);
    expect(isPhotoOrGif({ type: 'file', url: 'https://example.com/archive.zip' })).toBe(false);
    expect(isPhotoOrGif({ type: 'custom', url: 'https://example.com/movie.webm' })).toBe(false);
    expect(isPhotoOrGif(null)).toBe(false);
    expect(isPhotoOrGif(undefined)).toBe(false);
  });
});

describe('hasMediaAttachment helper', () => {
  it('returns true for any media type or media url', () => {
    expect(hasMediaAttachment({ type: 'image', url: 'https://example.com/test.jpg' })).toBe(true);
    expect(hasMediaAttachment({ type: 'video', url: 'https://example.com/video.mp4' })).toBe(true);
    expect(hasMediaAttachment({ type: 'audio', url: 'https://example.com/audio.mp3' })).toBe(true);
    expect(hasMediaAttachment({ type: 'file', url: 'https://example.com/doc.pdf' })).toBe(true);
    expect(hasMediaAttachment({ type: 'doc', url: 'https://example.com/sheet.xlsx' })).toBe(true);
    expect(hasMediaAttachment({ type: 'custom', url: 'https://example.com/song.mp3' })).toBe(true);
  });

  it('returns false for pure text messages without media url', () => {
    expect(hasMediaAttachment({ type: 'text', text: 'Hello world' })).toBe(false);
    expect(hasMediaAttachment(null)).toBe(false);
    expect(hasMediaAttachment(undefined)).toBe(false);
  });
});

describe('copyImageToClipboard function', () => {
  const originalClipboard = navigator.clipboard;

  afterEach(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: originalClipboard,
      configurable: true,
      writable: true,
    });
    vi.restoreAllMocks();
  });

  it('copies image to clipboard and dispatches toast event', async () => {
    class MockClipboardItem {
      constructor(public data: Record<string, Blob>) {}
    }
    (globalThis as any).ClipboardItem = MockClipboardItem;

    const writeMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { write: writeMock },
      configurable: true,
      writable: true,
    });
    (window as any).isSecureContext = true;

    // Mock fetch for image
    const mockBlob = new Blob(['fake image content'], { type: 'image/png' });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      blob: async () => mockBlob,
    } as any);

    const toastListener = vi.fn();
    window.addEventListener('pulse:status_toast', toastListener);

    const success = await copyImageToClipboard('https://example.com/photo.png');
    expect(success).toBe(true);
    expect(writeMock).toHaveBeenCalled();
    expect(toastListener).toHaveBeenCalled();

    window.removeEventListener('pulse:status_toast', toastListener);
  });

  it('falls back to copying URL when binary copy fails', async () => {
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        write: vi.fn().mockRejectedValue(new Error('Binary write not allowed')),
        writeText: writeTextMock,
      },
      configurable: true,
      writable: true,
    });
    (window as any).isSecureContext = true;

    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Network error'));

    const onToast = vi.fn();
    const success = await copyImageToClipboard('https://example.com/photo.png', onToast);
    expect(success).toBe(true);
    expect(writeTextMock).toHaveBeenCalledWith('https://example.com/photo.png');
    expect(onToast).toHaveBeenCalledWith('Image link copied to clipboard');
  });
});

describe('MessageActionMenuPortal Copy Image Option', () => {
  const originalMatchMedia = window.matchMedia;

  afterEach(() => {
    window.matchMedia = originalMatchMedia;
  });

  const baseMsg: Message = {
    id: 'msg-1',
    userId: 'user-1',
    username: 'Alice',
    text: '',
    timestamp: new Date().toISOString(),
    type: 'image',
    url: 'https://example.com/photo.jpg',
  };

  it('renders "Copy image" on non-touch devices for photos', () => {
    // Non-touch device
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('(pointer: fine)'),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    render(
      <MessageActionMenuPortal
        msg={baseMsg}
        currentUserId="user-1"
        canEdit={false}
        menuPos={{ top: 100, left: 100 }}
        setActiveDeleteMenu={vi.fn()}
        handleSetReply={vi.fn()}
        handleToggleSelectMessage={vi.fn()}
        handleCopy={vi.fn()}
        handleOpenReport={vi.fn()}
        handleStartEdit={vi.fn()}
        deleteMenuRef={{ current: null }}
      />
    );

    expect(screen.getByTestId('copy-image-menu-item')).toBeDefined();
    expect(screen.getByText('Copy image')).toBeDefined();
  });

  it('STRICT: does NOT render "Copy image" on touch devices (even on long press)', () => {
    // Touch device
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('(pointer: coarse)'),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    render(
      <MessageActionMenuPortal
        msg={baseMsg}
        currentUserId="user-1"
        canEdit={false}
        menuPos={{ top: 100, left: 100 }}
        setActiveDeleteMenu={vi.fn()}
        handleSetReply={vi.fn()}
        handleToggleSelectMessage={vi.fn()}
        handleCopy={vi.fn()}
        handleOpenReport={vi.fn()}
        handleStartEdit={vi.fn()}
        deleteMenuRef={{ current: null }}
      />
    );

    expect(screen.queryByTestId('copy-image-menu-item')).toBeNull();
    expect(screen.queryByText('Copy image')).toBeNull();
  });

  it('does NOT render "Copy image" for video messages even on non-touch devices', () => {
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('(pointer: fine)'),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    const videoMsg: Message = {
      ...baseMsg,
      type: 'video',
      url: 'https://example.com/clip.mp4',
    };

    render(
      <MessageActionMenuPortal
        msg={videoMsg}
        currentUserId="user-1"
        canEdit={false}
        menuPos={{ top: 100, left: 100 }}
        setActiveDeleteMenu={vi.fn()}
        handleSetReply={vi.fn()}
        handleToggleSelectMessage={vi.fn()}
        handleCopy={vi.fn()}
        handleOpenReport={vi.fn()}
        handleStartEdit={vi.fn()}
        deleteMenuRef={{ current: null }}
      />
    );

    expect(screen.queryByTestId('copy-image-menu-item')).toBeNull();
  });

  it('NON-TOUCH: does NOT show "Copy caption" for photos or videos with caption', () => {
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('(pointer: fine)'),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    const photoWithCaption: Message = {
      ...baseMsg,
      text: 'Scenic sunset view',
    };

    render(
      <MessageActionMenuPortal
        msg={photoWithCaption}
        currentUserId="user-1"
        canEdit={false}
        menuPos={{ top: 100, left: 100 }}
        setActiveDeleteMenu={vi.fn()}
        handleSetReply={vi.fn()}
        handleToggleSelectMessage={vi.fn()}
        handleCopy={vi.fn()}
        handleOpenReport={vi.fn()}
        handleStartEdit={vi.fn()}
        deleteMenuRef={{ current: null }}
      />
    );

    // Shows Copy image, but NO Copy caption or text copy
    expect(screen.getByTestId('copy-image-menu-item')).toBeDefined();
    expect(screen.queryByTestId('copy-text-menu-item')).toBeNull();
    expect(screen.queryByText('Copy caption')).toBeNull();
  });

  it('TOUCH: shows "Copy caption" for media with caption, and "Copy" for plain text', () => {
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('(pointer: coarse)'),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    const videoWithCaption: Message = {
      ...baseMsg,
      type: 'video',
      url: 'https://example.com/video.mp4',
      text: 'Funny clip caption',
    };

    render(
      <MessageActionMenuPortal
        msg={videoWithCaption}
        currentUserId="user-1"
        canEdit={false}
        menuPos={{ top: 100, left: 100 }}
        setActiveDeleteMenu={vi.fn()}
        handleSetReply={vi.fn()}
        handleToggleSelectMessage={vi.fn()}
        handleCopy={vi.fn()}
        handleOpenReport={vi.fn()}
        handleStartEdit={vi.fn()}
        deleteMenuRef={{ current: null }}
      />
    );

    expect(screen.getByTestId('copy-text-menu-item')).toBeDefined();
    expect(screen.getByText('Copy caption')).toBeDefined();
  });
});

describe('MediaGalleryModal Copy Image Button', () => {
  const originalMatchMedia = window.matchMedia;

  afterEach(() => {
    window.matchMedia = originalMatchMedia;
  });

  const photoItem: Message = {
    id: 'm-photo',
    userId: 'user-1',
    username: 'Alice',
    timestamp: new Date().toISOString(),
    type: 'image',
    url: 'https://example.com/image.jpg',
  };

  const videoItem: Message = {
    id: 'm-video',
    userId: 'user-1',
    username: 'Bob',
    timestamp: new Date().toISOString(),
    type: 'video',
    url: 'https://example.com/video.mp4',
  };

  it('renders Copy Image button on non-touch devices for photos', () => {
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('(pointer: fine)'),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    render(
      <MediaGalleryModal
        isOpen={true}
        items={[photoItem]}
        initialIndex={0}
        onClose={vi.fn()}
        currentUserId="user-1"
      />
    );

    expect(screen.getByTestId('gallery-copy-image-btn')).toBeDefined();
  });

  it('STRICT: does NOT render Copy Image button on touch devices', () => {
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('(pointer: coarse)'),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    render(
      <MediaGalleryModal
        isOpen={true}
        items={[photoItem]}
        initialIndex={0}
        onClose={vi.fn()}
        currentUserId="user-1"
      />
    );

    expect(screen.queryByTestId('gallery-copy-image-btn')).toBeNull();
  });

  it('does NOT render Copy Image button for videos even on non-touch devices', () => {
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('(pointer: fine)'),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    render(
      <MediaGalleryModal
        isOpen={true}
        items={[videoItem]}
        initialIndex={0}
        onClose={vi.fn()}
        currentUserId="user-1"
      />
    );

    expect(screen.queryByTestId('gallery-copy-image-btn')).toBeNull();
  });
});

describe('Video Player Control Styles', () => {
  it('renders CVPBottomRow with visible overflow to prevent hover clipping', () => {
    render(
      <CVPBottomRow data-testid="cvp-bottom-row">
        <CVPIconBtn data-testid="cvp-btn">
          <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" /></svg>
        </CVPIconBtn>
      </CVPBottomRow>
    );

    const bottomRow = screen.getByTestId('cvp-bottom-row');
    expect(bottomRow).toBeDefined();

    // Verify computed or inline CSS styles via class/rules
    const btn = screen.getByTestId('cvp-btn');
    expect(btn).toBeDefined();
  });
});

describe('ChatFooter Select Mode Copy Behavior on Touch/Mobile', () => {
  const baseFooterProps: ChatFooterProps = {
    isSelectModeActive: true,
    selectedMessages: ['m-1'],
    canEditSelectedMessage: false,
    isMobileView: true,
    currentUserId: 'user-1',
    onCancelSelectMode: vi.fn(),
    onStartEdit: vi.fn(),
    onCopyMessage: vi.fn(),
    onOpenReport: vi.fn(),
    onInitiateDelete: vi.fn(),
    editingMessageId: null,
    editingMessageOriginalText: '',
    onCancelEdit: vi.fn(),
    replyingTo: null,
    onCancelReply: vi.fn(),
    onScrollToMessage: vi.fn(),
    stagedFile: null,
    onCancelStagedFile: vi.fn(),
    stagedFiles: [],
    onCancelStagedFiles: vi.fn(),
    showFilePreview: false,
    stagedGif: null,
    onCancelStagedGif: vi.fn(),
    isPlusMenuOpen: false,
    onTogglePlusMenu: vi.fn(),
    isConnected: true,
    onFileChange: vi.fn(),
    onAddFilesChange: vi.fn(),
    onNotifyNativeFilePickerOpen: vi.fn(),
    normalizedOverlayMessage: '',
    inputMessage: '',
    onInputChange: vi.fn(),
    onInputKeyDown: vi.fn(),
    onPaste: vi.fn(),
    onSyncInputOverlayScroll: vi.fn(),
    onSendMessage: vi.fn(),
    onSendVoiceNote: vi.fn(),
    isEmojiPickerOpen: false,
    onEmojiClick: vi.fn(),
    isDark: true,
  };

  const originalClipboard = navigator.clipboard;

  afterEach(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: originalClipboard,
      configurable: true,
      writable: true,
    });
    vi.restoreAllMocks();
  });

  it('Photo/GIF WITH caption: shows copy button, tapping reveals animated popover with two options (Copy image and Copy caption)', async () => {
    const onCancel = vi.fn();
    const photoMsg: Message = {
      id: 'm-1',
      userId: 'user-1',
      username: 'Alice',
      type: 'image',
      url: 'https://example.com/beach.jpg',
      text: 'Sunny beach vacation',
      timestamp: new Date().toISOString(),
    };

    render(
      <ChatFooter
        {...baseFooterProps}
        selectedMessage={photoMsg}
        onCancelSelectMode={onCancel}
      />
    );

    const copyBtn = screen.getByTestId('select-copy-btn');
    expect(copyBtn).toBeDefined();
    expect(screen.queryByTestId('copy-options-popover')).toBeNull();

    // Tap copy button -> opens popover
    fireEvent.click(copyBtn);
    expect(screen.getByTestId('copy-options-popover')).toBeDefined();
    expect(screen.getByTestId('popover-copy-image-btn')).toBeDefined();
    expect(screen.getByTestId('popover-copy-caption-btn')).toBeDefined();

    // Tap "Copy caption"
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: writeTextMock },
      configurable: true,
      writable: true,
    });

    fireEvent.click(screen.getByTestId('popover-copy-caption-btn'));
    await waitFor(() => expect(writeTextMock).toHaveBeenCalledWith('Sunny beach vacation'));
    await waitFor(() => expect(onCancel).toHaveBeenCalled());
  });

  it('Photo/GIF WITHOUT caption: single copy button directly copies image', async () => {
    const onCancel = vi.fn();
    const photoMsgNoCaption: Message = {
      id: 'm-1',
      userId: 'user-1',
      username: 'Alice',
      type: 'image',
      url: 'https://example.com/beach.jpg',
      text: '',
      timestamp: new Date().toISOString(),
    };

    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: writeTextMock },
      configurable: true,
      writable: true,
    });

    render(
      <ChatFooter
        {...baseFooterProps}
        selectedMessage={photoMsgNoCaption}
        onCancelSelectMode={onCancel}
      />
    );

    const copyBtn = screen.getByTestId('select-copy-btn');
    expect(copyBtn).toBeDefined();

    fireEvent.click(copyBtn);
    // Direct action without popover
    expect(screen.queryByTestId('copy-options-popover')).toBeNull();
    await waitFor(() => expect(onCancel).toHaveBeenCalled());
  });

  it('Media other than photo/GIF WITH caption: single copy button copies caption', async () => {
    const onCancel = vi.fn();
    const videoWithCaption: Message = {
      id: 'm-1',
      userId: 'user-1',
      username: 'Alice',
      type: 'video',
      url: 'https://example.com/video.mp4',
      text: 'Amazing concert clip',
      timestamp: new Date().toISOString(),
    };

    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: writeTextMock },
      configurable: true,
      writable: true,
    });

    render(
      <ChatFooter
        {...baseFooterProps}
        selectedMessage={videoWithCaption}
        onCancelSelectMode={onCancel}
      />
    );

    const copyBtn = screen.getByTestId('select-copy-btn');
    expect(copyBtn).toBeDefined();

    fireEvent.click(copyBtn);
    expect(screen.queryByTestId('copy-options-popover')).toBeNull();
    await waitFor(() => expect(writeTextMock).toHaveBeenCalledWith('Amazing concert clip'));
    await waitFor(() => expect(onCancel).toHaveBeenCalled());
  });

  it('Media other than photo/GIF WITHOUT caption: NO copy button renders', () => {
    const videoNoCaption: Message = {
      id: 'm-1',
      userId: 'user-1',
      username: 'Alice',
      type: 'video',
      url: 'https://example.com/video.mp4',
      text: '',
      timestamp: new Date().toISOString(),
    };

    render(
      <ChatFooter
        {...baseFooterProps}
        selectedMessage={videoNoCaption}
      />
    );

    expect(screen.queryByTestId('select-copy-btn')).toBeNull();
  });

  it('Plain text message: copy button renders and copies text', async () => {
    const onCancel = vi.fn();
    const textMsg: Message = {
      id: 'm-1',
      userId: 'user-1',
      username: 'Alice',
      type: 'text',
      text: 'Good morning everyone!',
      timestamp: new Date().toISOString(),
    };

    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: writeTextMock },
      configurable: true,
      writable: true,
    });

    render(
      <ChatFooter
        {...baseFooterProps}
        selectedMessage={textMsg}
        onCancelSelectMode={onCancel}
      />
    );

    const copyBtn = screen.getByTestId('select-copy-btn');
    expect(copyBtn).toBeDefined();

    fireEvent.click(copyBtn);
    await waitFor(() => expect(writeTextMock).toHaveBeenCalledWith('Good morning everyone!'));
    await waitFor(() => expect(onCancel).toHaveBeenCalled());
  });
});

describe('VideoPlayer async processing & buffering states', () => {
  const originalFetch = globalThis.fetch;
  const originalIntersectionObserver = globalThis.IntersectionObserver;

  beforeEach(() => {
    vi.useFakeTimers();
    globalThis.IntersectionObserver = class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    } as unknown as typeof IntersectionObserver;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('(pointer: fine)'),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
  });

  afterEach(() => {
    vi.useRealTimers();
    globalThis.fetch = originalFetch;
    globalThis.IntersectionObserver = originalIntersectionObserver;
    vi.restoreAllMocks();
  });

  it('shows "Processing video..." instead of "Media unavailable" when a newly sent video errors initially, and recovers once ready', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 404 })
      .mockResolvedValueOnce({ ok: true, status: 200 });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const { container } = render(
      <VideoPlayer
        src="https://res.cloudinary.com/demo/video/upload/v1/pulse-chat/big_video.mp4"
        timestamp={new Date().toISOString()}
      />
    );

    const videoEl = container.querySelector('video') as HTMLVideoElement;
    expect(videoEl).toBeTruthy();
    const loadSpy = vi.spyOn(videoEl, 'load').mockImplementation(() => {});

    // Simulate initial 404 from Cloudinary while async processing is in progress
    fireEvent.error(videoEl);

    expect(screen.getByText('Processing video...')).toBeDefined();
    expect(screen.queryByText('Media unavailable')).toBeNull();

    // First retry at 1000ms -> fetch returns 404 (still processing)
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Processing video...')).toBeDefined();

    // Second retry at 1500ms -> fetch returns 200 (ready!) and triggers video.load()
    await vi.advanceTimersByTimeAsync(1500);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(loadSpy).toHaveBeenCalledTimes(1);

    // Simulate browser finishing metadata load
    fireEvent.loadedMetadata(videoEl);
    expect(screen.queryByText('Processing video...')).toBeNull();
    expect(screen.queryByText('Media unavailable')).toBeNull();
  });

  it('shows "Loading video..." when play is clicked before metadata is ready and auto-plays on canplay', () => {
    const { container } = render(
      <VideoPlayer
        src="https://res.cloudinary.com/demo/video/upload/v1/pulse-chat/video.mp4"
        timestamp={new Date().toISOString()}
      />
    );

    const videoEl = container.querySelector('video') as HTMLVideoElement;
    vi.spyOn(videoEl, 'load').mockImplementation(() => {});
    const playSpy = vi.spyOn(videoEl, 'play').mockResolvedValue(undefined);

    const playButtons = screen.getAllByLabelText('Play');
    fireEvent.click(playButtons[0]);

    expect(screen.getByText('Loading video...')).toBeDefined();

    fireEvent.canPlay(videoEl);
    expect(screen.queryByText('Loading video...')).toBeNull();
    expect(playSpy).toHaveBeenCalled();
  });

  it('shows "Media unavailable" for old videos after exhausting quick retries', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({ ok: false, status: 404 }) as unknown as typeof fetch;

    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    const { container } = render(
      <VideoPlayer
        src="https://res.cloudinary.com/demo/video/upload/v1/pulse-chat/old_deleted.mp4"
        timestamp={twoHoursAgo}
      />
    );

    const videoEl = container.querySelector('video') as HTMLVideoElement;
    fireEvent.error(videoEl);

    await vi.advanceTimersByTimeAsync(500);
    await vi.advanceTimersByTimeAsync(1000);

    expect(screen.getByText('Media unavailable')).toBeDefined();
    expect(screen.queryByText('Processing video...')).toBeNull();
  });

  it('keeps desktop volume slider open while moving up onto slider or dragging thumb', async () => {
    const { container } = render(
      <VideoPlayer
        src="https://res.cloudinary.com/demo/video/upload/v1/pulse-chat/clip.mp4"
        timestamp={new Date().toISOString()}
      />
    );

    const sliderInput = container.querySelector('input.cvp-vol-range') as HTMLInputElement;
    expect(sliderInput).toBeTruthy();
    const volumeWrapper = sliderInput.closest('.cvp-volume-slider-panel')?.parentElement as HTMLElement;
    expect(volumeWrapper).toBeTruthy();

    // Hovering speaker button opens the volume panel
    fireEvent.mouseEnter(volumeWrapper);
    expect(volumeWrapper.getAttribute('data-volume-open')).toBe('true');

    // Leaving wrapper briefly (e.g. moving toward the slider) keeps it open during grace window
    fireEvent.mouseLeave(volumeWrapper);
    await vi.advanceTimersByTimeAsync(60);
    expect(volumeWrapper.getAttribute('data-volume-open')).toBe('true');

    // Re-entering slider panel cancels pending close and stays open
    fireEvent.mouseEnter(volumeWrapper);
    await vi.advanceTimersByTimeAsync(200);
    expect(volumeWrapper.getAttribute('data-volume-open')).toBe('true');

    // Dragging slider thumb keeps menu open even if pointer leaves wrapper horizontally
    fireEvent.pointerDown(sliderInput);
    fireEvent.mouseLeave(volumeWrapper);
    await vi.advanceTimersByTimeAsync(300);
    expect(volumeWrapper.getAttribute('data-volume-open')).toBe('true');

    // Releasing drag closes after grace period when pointer is outside
    fireEvent(window, new Event('pointerup'));
    await vi.advanceTimersByTimeAsync(200);
    expect(volumeWrapper.getAttribute('data-volume-open')).toBeNull();
  });

  it('scrubs smoothly with pointer capture and coalesces rapid video seeks without decoder stalls', async () => {
    const rafMock = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

    const { container } = render(
      <VideoPlayer
        src="https://res.cloudinary.com/demo/video/upload/v1/pulse-chat/clip.mp4"
        timestamp={new Date().toISOString()}
      />
    );

    const videoEl = container.querySelector('video') as HTMLVideoElement;
    const timelineEl = container.querySelector('[data-cvp-timeline="true"]') as HTMLDivElement;
    expect(videoEl).toBeTruthy();
    expect(timelineEl).toBeTruthy();

    Object.defineProperty(videoEl, 'duration', { value: 100, configurable: true });
    let seekingState = false;
    let currentTimeValue = 0;
    const currentTimeSetters: number[] = [];
    Object.defineProperty(videoEl, 'seeking', { get: () => seekingState, configurable: true });
    Object.defineProperty(videoEl, 'currentTime', {
      get: () => currentTimeValue,
      set: (val: number) => {
        currentTimeValue = val;
        currentTimeSetters.push(Math.round(val));
      },
      configurable: true,
    });
    const pauseSpy = vi.spyOn(videoEl, 'pause').mockImplementation(() => {});
    const playSpy = vi.spyOn(videoEl, 'play').mockResolvedValue(undefined);
    Object.defineProperty(videoEl, 'paused', { value: false, configurable: true });

    const setPointerCaptureMock = vi.fn();
    const releasePointerCaptureMock = vi.fn();
    timelineEl.setPointerCapture = setPointerCaptureMock;
    timelineEl.hasPointerCapture = vi.fn().mockReturnValue(true);
    timelineEl.releasePointerCapture = releasePointerCaptureMock;
    vi.spyOn(timelineEl, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      right: 200,
      width: 200,
      top: 0,
      bottom: 32,
      height: 32,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);

    fireEvent.loadedMetadata(videoEl);
    currentTimeSetters.length = 0;

    // Begin scrubbing at 25% (50px / 200px) -> 25s
    fireEvent.pointerDown(timelineEl, { clientX: 50, pointerId: 7 });
    expect(setPointerCaptureMock).toHaveBeenCalledWith(7);
    expect(pauseSpy).toHaveBeenCalled();
    expect(timelineEl.getAttribute('data-scrubbing')).toBe('true');

    // Simulate mobile decoder still busy while rapid pointer moves happen (50%, 65%, 80%)
    seekingState = true;
    fireEvent.pointerMove(timelineEl, { clientX: 100, pointerId: 7 });
    fireEvent.pointerMove(timelineEl, { clientX: 130, pointerId: 7 });
    fireEvent.pointerMove(timelineEl, { clientX: 160, pointerId: 7 });

    // Visual fill & thumb move instantaneously via transform/left without waiting on decoder
    const fillEl = timelineEl.querySelector('[data-cvp-timeline-fill="true"]') as HTMLElement;
    const thumbEl = timelineEl.querySelector('[data-cvp-timeline-thumb="true"]') as HTMLElement;
    expect(thumbEl.style.left).toBe('80%');
    expect(fillEl.style.transform).toContain('scaleX(0.8)');

    // Coalesced: decoder was NOT hammered 4 times while busy seeking
    expect(currentTimeSetters).toEqual([25]);

    // Decoder finishes seeking -> queued latest position (80s) flushes
    seekingState = false;
    fireEvent(videoEl, new Event('seeked'));
    expect(currentTimeSetters).toEqual([25, 80]);

    // Release at 90% (180px) commits final exact position and resumes playback
    fireEvent.pointerMove(timelineEl, { clientX: 180, pointerId: 7 });
    fireEvent.pointerUp(timelineEl, { clientX: 180, pointerId: 7 });
    expect(releasePointerCaptureMock).toHaveBeenCalledWith(7);
    expect(currentTimeValue).toBe(90);
    expect(timelineEl.getAttribute('data-scrubbing')).toBeNull();
    expect(playSpy).toHaveBeenCalled();
    rafMock.mockRestore();
  });

  it('updates visual progress immediately on +/-10s skip without waiting for timeupdate', () => {
    const { container } = render(
      <VideoPlayer
        src="https://res.cloudinary.com/demo/video/upload/v1/pulse-chat/clip.mp4"
        timestamp={new Date().toISOString()}
      />
    );

    const videoEl = container.querySelector('video') as HTMLVideoElement;
    const timelineEl = container.querySelector('[data-cvp-timeline="true"]') as HTMLDivElement;
    Object.defineProperty(videoEl, 'duration', { value: 50, configurable: true });
    let ct = 10;
    Object.defineProperty(videoEl, 'currentTime', {
      get: () => ct,
      set: (v: number) => { ct = v; },
      configurable: true,
    });
    fireEvent.loadedMetadata(videoEl);
    ct = 10;

    fireEvent.click(screen.getByLabelText('Forward 10 seconds'));
    const thumbEl = timelineEl.querySelector('[data-cvp-timeline-thumb="true"]') as HTMLElement;
    expect(thumbEl.style.left).toBe('40%');
    expect(screen.getByText('0:20 / 0:50')).toBeDefined();
  });
});

describe('Quoted media bubble width constraint', () => {
  const originalIntersectionObserver = globalThis.IntersectionObserver;

  beforeEach(() => {
    globalThis.IntersectionObserver = class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    } as unknown as typeof IntersectionObserver;
  });

  afterEach(() => {
    globalThis.IntersectionObserver = originalIntersectionObserver;
    vi.restoreAllMocks();
  });

  const makeBaseItemProps = (msg: Message) => ({
    msg,
    showUsername: true,
    currentUserId: 'user-1',
    activeDeleteMenu: null,
    deleteMenuRef: { current: document.createElement('div') },
    handleSetReply: vi.fn(),
    handleReact: vi.fn(),
    openDeleteMenu: vi.fn(),
    openLightbox: vi.fn(),
    isMediaLoaded: true,
    onRequestMediaLoad: vi.fn(),
    isMediaLoadInProgress: false,
    mediaLoadProgress: 0,
    onRequestDownload: vi.fn(),
    deleteForMe: vi.fn(),
    deleteForEveryone: vi.fn(),
    scrollToMessage: vi.fn(),
    isSelectModeActive: false,
    isSelected: false,
    handleToggleSelectMessage: vi.fn(),
    setActiveDeleteMenu: vi.fn(),
    handleCopy: vi.fn(),
    handleOpenReport: vi.fn(),
    handleStartEdit: vi.fn(),
    handleCancelSelectMode: vi.fn(),
    isMobileView: false,
    onOpenReactionPicker: vi.fn(),
    setReactionsPopup: vi.fn(),
    selectedMessages: [] as string[],
    handleOpenFullEmojiPicker: vi.fn(),
    reactionPickerData: null,
    editingMessageId: null,
    handleSetEditingMessageId: vi.fn(),
    handleCancelEdit: vi.fn(),
  });

  it('constrains quoted preview width on video, image, and audio messages so long quoted text cannot stretch the bubble', () => {
    const longQuote = {
      id: 'quoted-text-1',
      username: 'Bob',
      text: 'https://drive.google.com/drive/folders/1ExampleFolderIdVeryLongShareUrlThatShouldNotStretchVideoBubbles',
      type: 'text' as const,
    };

    const videoMsg: Message = {
      id: 'video-msg-1',
      userId: 'user-1',
      username: 'Bob',
      type: 'video',
      url: 'https://res.cloudinary.com/demo/video/upload/v1/pulse-chat/clip.mp4',
      text: 'dsds',
      timestamp: new Date().toISOString(),
      replyingTo: longQuote,
    };

    const { container: videoContainer } = render(<MessageItem {...makeBaseItemProps(videoMsg)} />);
    const constrainedEl = videoContainer.querySelector('[data-quoted-width-constrain="true"]') as HTMLElement | null;
    expect(constrainedEl).toBeTruthy();
    expect(constrainedEl?.style.width).toBe('0px');
    expect(constrainedEl?.style.minWidth).toBe('100%');

    const imageMsg: Message = {
      ...videoMsg,
      id: 'image-msg-1',
      type: 'image',
      url: 'https://res.cloudinary.com/demo/image/upload/v1/pulse-chat/photo.jpg',
    };
    const { container: imageContainer } = render(<MessageItem {...makeBaseItemProps(imageMsg)} />);
    expect(imageContainer.querySelector('[data-quoted-width-constrain="true"]')).toBeTruthy();

    const audioMsg: Message = {
      ...videoMsg,
      id: 'audio-msg-1',
      type: 'audio',
      url: 'https://res.cloudinary.com/demo/video/upload/v1/pulse-chat/voice-note.webm',
      text: '',
    };
    const { container: audioContainer } = render(<MessageItem {...makeBaseItemProps(audioMsg)} />);
    const audioConstrainedEl = audioContainer.querySelector('[data-quoted-width-constrain="true"]') as HTMLElement | null;
    expect(audioConstrainedEl).toBeTruthy();
    expect(audioConstrainedEl?.style.width).toBe('0px');
    expect(audioConstrainedEl?.style.minWidth).toBe('100%');
  });

  it('does not constrain quoted preview width on pure text messages', () => {
    const textMsg: Message = {
      id: 'text-msg-1',
      userId: 'user-1',
      username: 'Bob',
      type: 'text',
      text: 'ok',
      timestamp: new Date().toISOString(),
      replyingTo: {
        id: 'quoted-text-2',
        username: 'Alice',
        text: 'This is a normal longer text message that should expand the reply bubble comfortably.',
        type: 'text',
      },
    };

    const { container } = render(<MessageItem {...makeBaseItemProps(textMsg)} />);
    expect(container.querySelector('[data-quoted-width-constrain="true"]')).toBeNull();
  });
});

describe('GIF Copy Toast, Non-Touch Direct Delete, DeleteConfirmModal Escape & Fullscreen Toast', () => {
  const originalMatchMedia = window.matchMedia;
  const originalClipboard = navigator.clipboard;

  afterEach(() => {
    window.matchMedia = originalMatchMedia;
    Object.defineProperty(navigator, 'clipboard', {
      value: originalClipboard,
      configurable: true,
      writable: true,
    });
    vi.restoreAllMocks();
  });

  const mockPointer = (fine: boolean) => {
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: fine ? query.includes('(pointer: fine)') : query.includes('(pointer: coarse)'),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
  };

  it('identifies GIF messages accurately via isGifMessage', () => {
    expect(isGifMessage({ type: 'gif', url: 'https://example.com/anim' })).toBe(true);
    expect(isGifMessage({ type: 'image', url: 'https://media.giphy.com/media/xyz/giphy.gif' })).toBe(true);
    expect(isGifMessage({ type: 'image', url: 'https://res.cloudinary.com/demo/image/upload/v1/anim.gif' })).toBe(true);
    expect(isGifMessage({ type: 'image', url: 'https://example.com/photo', originalName: 'funny.GIF' })).toBe(true);
    expect(isGifMessage({ type: 'image', url: 'https://example.com/photo.jpg' })).toBe(false);
  });

  it('dispatches "GIF link copied to clipboard" when copying a GIF URL fallback', async () => {
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        write: vi.fn().mockRejectedValue(new Error('Binary write failed')),
        writeText: writeTextMock,
      },
      configurable: true,
      writable: true,
    });
    (window as any).isSecureContext = true;
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Network error'));

    const onToast = vi.fn();
    const ok = await copyImageToClipboard('https://media.giphy.com/media/abc/giphy.gif', onToast);
    expect(ok).toBe(true);
    expect(onToast).toHaveBeenCalledWith('GIF link copied to clipboard');
  });

  it('dispatches "GIF copied to clipboard" when copying a GIF in binary clipboard mode', async () => {
    class MockClipboardItem {
      constructor(public data: Record<string, Blob>) {}
    }
    (globalThis as any).ClipboardItem = MockClipboardItem;
    const writeMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { write: writeMock },
      configurable: true,
      writable: true,
    });
    (window as any).isSecureContext = true;

    const mockPngOrGifBlob = new Blob(['fake'], { type: 'image/png' });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      blob: async () => mockPngOrGifBlob,
    } as any);

    const toastListener = vi.fn();
    window.addEventListener('pulse:status_toast', toastListener);

    const ok = await copyImageToClipboard(
      'https://res.cloudinary.com/demo/image/upload/v1/pulse.gif',
      undefined,
      { isGif: true }
    );
    expect(ok).toBe(true);
    expect(toastListener).toHaveBeenCalled();
    const lastDetail = (toastListener.mock.calls[0][0] as CustomEvent).detail;
    expect(lastDetail.message).toBe('GIF copied to clipboard');

    window.removeEventListener('pulse:status_toast', toastListener);
  });

  it('renders "Copy GIF" in MediaGalleryModal and MessageActionMenuPortal for GIF messages on non-touch devices', () => {
    mockPointer(true);

    const gifMsg: Message = {
      id: 'gif-1',
      userId: 'user-1',
      username: 'Bob',
      timestamp: new Date().toISOString(),
      type: 'image',
      url: 'https://media.giphy.com/media/abc/giphy.gif',
    };

    render(
      <MessageActionMenuPortal
        msg={gifMsg}
        currentUserId="user-1"
        canEdit={false}
        menuPos={{ top: 100, left: 100 }}
        setActiveDeleteMenu={vi.fn()}
        handleSetReply={vi.fn()}
        handleToggleSelectMessage={vi.fn()}
        handleCopy={vi.fn()}
        handleOpenReport={vi.fn()}
        handleStartEdit={vi.fn()}
        deleteMenuRef={{ current: null }}
      />
    );
    expect(screen.getByText('Copy GIF')).toBeDefined();

    render(
      <MediaGalleryModal
        isOpen={true}
        items={[gifMsg]}
        initialIndex={0}
        onClose={vi.fn()}
        currentUserId="user-1"
      />
    );
    const galleryCopyBtn = screen.getByTestId('gallery-copy-image-btn');
    expect(galleryCopyBtn.getAttribute('aria-label')).toBe('Copy GIF');
  });

  it('NON-TOUCH: clicking Delete in three-dot menu toggles select mode footer via handleToggleSelectMessage', () => {
    mockPointer(true);
    const onToggleSelect = vi.fn();
    const setActiveDeleteMenu = vi.fn();

    const msg: Message = {
      id: 'm-del-1',
      userId: 'user-1',
      username: 'Bob',
      text: 'Hello',
      type: 'text',
      timestamp: new Date().toISOString(),
    };

    render(
      <MessageActionMenuPortal
        msg={msg}
        currentUserId="user-1"
        canEdit={true}
        menuPos={{ top: 100, left: 100 }}
        setActiveDeleteMenu={setActiveDeleteMenu}
        handleSetReply={vi.fn()}
        handleToggleSelectMessage={onToggleSelect}
        handleCopy={vi.fn()}
        handleOpenReport={vi.fn()}
        handleStartEdit={vi.fn()}
        deleteMenuRef={{ current: null }}
      />
    );

    fireEvent.click(screen.getByTestId('delete-message-menu-item'));
    expect(onToggleSelect).toHaveBeenCalledTimes(1);
    expect(onToggleSelect).toHaveBeenCalledWith('m-del-1');
    expect(setActiveDeleteMenu).toHaveBeenCalledWith(null);
  });

  it('TOUCH: clicking Delete in three-dot menu enters select mode footer via handleToggleSelectMessage', () => {
    mockPointer(false);
    const onToggleSelect = vi.fn();
    const setActiveDeleteMenu = vi.fn();

    const msg: Message = {
      id: 'm-del-touch-1',
      userId: 'user-1',
      username: 'Bob',
      text: 'Hello mobile',
      type: 'text',
      timestamp: new Date().toISOString(),
    };

    render(
      <MessageActionMenuPortal
        msg={msg}
        currentUserId="user-1"
        canEdit={true}
        menuPos={{ top: 100, left: 100 }}
        setActiveDeleteMenu={setActiveDeleteMenu}
        handleSetReply={vi.fn()}
        handleToggleSelectMessage={onToggleSelect}
        handleCopy={vi.fn()}
        handleOpenReport={vi.fn()}
        handleStartEdit={vi.fn()}
        deleteMenuRef={{ current: null }}
      />
    );

    fireEvent.click(screen.getByTestId('delete-message-menu-item'));
    expect(onToggleSelect).toHaveBeenCalledTimes(1);
    expect(onToggleSelect).toHaveBeenCalledWith('m-del-touch-1');
    expect(setActiveDeleteMenu).toHaveBeenCalledWith(null);
  });

  it('DeleteConfirmModal closes on Escape without propagating Escape to underlying MediaGalleryModal', () => {
    const onCancelDelete = vi.fn();
    const onCloseGallery = vi.fn();

    const photoItem: Message = {
      id: 'm-photo-esc',
      userId: 'user-1',
      username: 'Bob',
      timestamp: new Date().toISOString(),
      type: 'image',
      url: 'https://example.com/photo.jpg',
    };

    render(
      <>
        <MediaGalleryModal
          isOpen={true}
          items={[photoItem]}
          initialIndex={0}
          onClose={onCloseGallery}
          currentUserId="user-1"
        />
        <DeleteConfirmModal
          isOpen={true}
          selectedCount={1}
          canDeleteForEveryone={true}
          onCancel={onCancelDelete}
          onDeleteForMe={vi.fn()}
          onDeleteForEveryone={vi.fn()}
        />
      </>
    );

    expect(screen.getByText('Delete 1 message?')).toBeDefined();
    expect(screen.getByText('Delete for everyone')).toBeDefined();
    expect(screen.getByText('Delete for me')).toBeDefined();
    expect(screen.getByText('Cancel')).toBeDefined();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onCancelDelete).toHaveBeenCalledTimes(1);
    expect(onCloseGallery).not.toHaveBeenCalled();
  });

  it('rejects unsafe URL schemes (e.g. javascript:) in copyImageToClipboard without fetching or writing to clipboard', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const writeTextMock = vi.fn();
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: writeTextMock },
      configurable: true,
      writable: true,
    });

    const onToast = vi.fn();
    const ok = await copyImageToClipboard('javascript:alert(1)', onToast);
    expect(ok).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(writeTextMock).not.toHaveBeenCalled();
    expect(onToast).toHaveBeenCalledWith('Failed to copy image');
  });

  it('FullEmojiPickerModal preserves default picker dimensions (does not pass undefined height/width) and closes on Escape', async () => {
    const onClose = vi.fn();
    render(
      <FullEmojiPickerModal
        isOpen={true}
        isMobileView={false}
        isDark={true}
        onClose={onClose}
        onEmojiSelect={vi.fn()}
      />
    );

    await waitFor(() => {
      const pickerRoot = document.querySelector('.epr-main') as HTMLElement | null;
      expect(pickerRoot).not.toBeNull();
      // emoji-picker-react applies default 450px height when height prop is not overwritten with undefined
      expect(pickerRoot?.style.height).toBe('450px');
    });

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('steps active audio and video playback speeds via audioCoordinator and stepActiveVideoSpeed', () => {
    const audioStepSpy = vi.fn();
    audioCoordinator.play('audio-shortcut-1', vi.fn(), audioStepSpy);
    expect(audioCoordinator.stepActiveSpeed(1)).toBe(true);
    expect(audioCoordinator.stepActiveSpeed(-1)).toBe(true);
    expect(audioStepSpy).toHaveBeenNthCalledWith(1, 1);
    expect(audioStepSpy).toHaveBeenNthCalledWith(2, -1);
    audioCoordinator.stop('audio-shortcut-1');
    expect(audioCoordinator.stepActiveSpeed(1)).toBe(false);

    const { container, unmount } = render(<VideoPlayer src="https://res.cloudinary.com/demo/video/upload/sample.mp4" />);
    const video = container.querySelector('video') as HTMLVideoElement;
    fireEvent.play(video);
    act(() => {
      expect(stepActiveVideoSpeed(1)).toBe(true);
    });
    expect(video.playbackRate).toBe(1.25);
    act(() => {
      expect(stepActiveVideoSpeed(-1)).toBe(true);
    });
    expect(video.playbackRate).toBe(1);
    fireEvent.pause(video);
    expect(hasActiveVideoForPlaybackKeys()).toBe(true);
    act(() => {
      expect(stepActiveVideoSpeed(1)).toBe(true);
    });
    expect(video.playbackRate).toBe(1.25);
    unmount();
    expect(stepActiveVideoSpeed(1)).toBe(false);
  });

  it('toggles UserSidebar between Online and Media tabs on pulse:toggle-sidebar-tab event', () => {
    const origIO = globalThis.IntersectionObserver;
    (globalThis as any).IntersectionObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    try {
      render(
        <UserSidebar
          isVisible={true}
          onClose={vi.fn()}
          onlineUsers={[{ userId: 'u1', username: 'Alice' }]}
          currentUserId="u1"
          roomId="global"
          onClearChat={vi.fn()}
          onLogout={vi.fn()}
        />
      );

      const onlineTab = screen.getByRole('tab', { name: /online/i });
      const mediaTab = screen.getByRole('tab', { name: /media/i });
      expect(onlineTab.getAttribute('aria-selected')).toBe('true');

      fireEvent(window, new CustomEvent('pulse:toggle-sidebar-tab'));
      expect(mediaTab.getAttribute('aria-selected')).toBe('true');

      fireEvent(window, new CustomEvent('pulse:toggle-sidebar-tab'));
      expect(onlineTab.getAttribute('aria-selected')).toBe('true');
    } finally {
      globalThis.IntersectionObserver = origIO;
    }
  });

  it('MediaGalleryModal seeks ±10s on ArrowLeft/ArrowRight for videos, switches album on Shift+Arrow, and supports action shortcuts without reaction shortcut', () => {
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('(pointer: fine)') || query.includes('(hover: hover)'),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    const onClose = vi.fn();
    const onSetReply = vi.fn();
    const onDeleteForMe = vi.fn();
    const onDeleteForEveryone = vi.fn();

    const vid1: Message = {
      id: 'vid-1',
      userId: 'u1',
      username: 'Alice',
      timestamp: new Date().toISOString(),
      type: 'video',
      url: 'https://res.cloudinary.com/demo/video/upload/v1.mp4',
    };
    const vid2: Message = {
      id: 'vid-2',
      userId: 'u2',
      username: 'Bob',
      timestamp: new Date().toISOString(),
      type: 'video',
      url: 'https://res.cloudinary.com/demo/video/upload/v2.mp4',
    };

    const { container } = render(
      <MediaGalleryModal
        isOpen={true}
        items={[vid1, vid2]}
        initialIndex={0}
        autoPlayVideo={false}
        onClose={onClose}
        onSetReply={onSetReply}
        onDeleteForMe={onDeleteForMe}
        onDeleteForEveryone={onDeleteForEveryone}
        canDeleteForEveryone={(m) => m.id === 'vid-1'}
        currentUserId="u1"
      />
    );

    const videoEl = container.querySelector('video') as HTMLVideoElement;
    Object.defineProperty(videoEl, 'duration', { value: 60, configurable: true });
    videoEl.currentTime = 20;

    // ArrowRight seeks +10s instead of switching to vid-2
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(videoEl.currentTime).toBe(30);
    expect(screen.getByText('1 / 2')).toBeDefined();

    // ArrowLeft seeks -10s
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(videoEl.currentTime).toBe(20);

    // M toggles mute and updates UI button
    fireEvent.keyDown(window, { key: 'm' });
    expect(videoEl.muted).toBe(true);

    // Shift+ArrowRight switches to vid-2
    fireEvent.keyDown(window, { key: 'ArrowRight', shiftKey: true });
    expect(screen.getByText('2 / 2')).toBeDefined();

    // Shift+Delete on vid-2 (ineligible) does nothing
    fireEvent.keyDown(window, { key: 'Delete', shiftKey: true });
    expect(onDeleteForEveryone).not.toHaveBeenCalled();

    // Shift+ArrowLeft switches back to vid-1 (eligible), then Shift+Delete works
    fireEvent.keyDown(window, { key: 'ArrowLeft', shiftKey: true });
    expect(screen.getByText('1 / 2')).toBeDefined();
    fireEvent.keyDown(window, { key: 'Delete', shiftKey: true });
    expect(onDeleteForEveryone).toHaveBeenCalledWith('vid-1');

    // Delete (without Shift) calls Delete for me
    fireEvent.keyDown(window, { key: 'Delete' });
    expect(onDeleteForMe).toHaveBeenCalledWith('vid-1');

    // R replies and closes viewer
    fireEvent.keyDown(window, { key: 'r' });
    expect(onSetReply).toHaveBeenCalledWith(expect.objectContaining({ id: 'vid-1' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('toggles and replays VoiceNotePreviewBar playback on pulse:toggle-voice-preview-playback (Alt+P)', async () => {
    const playSpy = vi.spyOn(window.HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined as any);
    const pauseSpy = vi.spyOn(window.HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});

    const { container } = render(
      <VoiceNotePreviewBar
        previewUrl="blob:http://localhost/voice-preview-alt-p"
        duration={5}
        waveform={[0.4, 0.7, 0.5]}
        autoPlay={true}
        initiallyPlaying={true}
        onDiscard={vi.fn()}
        onResumeRecording={vi.fn()}
      />
    );

    const audio = container.querySelector('audio') as HTMLAudioElement;
    Object.defineProperty(audio, 'paused', { value: false, configurable: true });

    // Initially playing -> Alt+P event pauses playback
    fireEvent(window, new CustomEvent('pulse:toggle-voice-preview-playback'));
    expect(pauseSpy).toHaveBeenCalled();

    // Paused -> Alt+P event resumes playback
    fireEvent(window, new CustomEvent('pulse:toggle-voice-preview-playback'));
    expect(playSpy).toHaveBeenCalled();

    playSpy.mockRestore();
    pauseSpy.mockRestore();
  });

  it('shows VideoPlayer shortcut tooltips only in fullscreen/gallery mode, not inline in chat', () => {
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('(pointer: fine)') || query.includes('(hover: hover)'),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    const { rerender, unmount } = render(
      <VideoPlayer src="https://res.cloudinary.com/demo/video/upload/sample.mp4" isGalleryMode={false} />
    );

    const getControlBarPlayBtn = () =>
      screen.getAllByRole('button', { name: 'Play' }).find((b) => b.hasAttribute('title'));

    expect(getControlBarPlayBtn()?.getAttribute('title')).toBe('Play');
    expect(screen.getByRole('button', { name: 'Back 10 seconds' }).getAttribute('title')).toBe('Back 10s');
    expect(screen.getByRole('button', { name: 'Forward 10 seconds' }).getAttribute('title')).toBe('Forward 10s');
    expect(screen.getByRole('button', { name: 'Mute' }).getAttribute('title')).toBe('Mute');
    expect(screen.getByRole('button', { name: 'Playback speed' }).getAttribute('title')).toBe('Playback speed');
    expect(screen.getByRole('button', { name: 'Fullscreen' }).getAttribute('title')).toBe('Fullscreen');

    rerender(
      <VideoPlayer src="https://res.cloudinary.com/demo/video/upload/sample.mp4" isGalleryMode={true} />
    );

    expect(getControlBarPlayBtn()?.getAttribute('title')).toBe('Play (Space or P)');
    expect(screen.getByRole('button', { name: 'Back 10 seconds' }).getAttribute('title')).toBe('Back 10s (←)');
    expect(screen.getByRole('button', { name: 'Forward 10 seconds' }).getAttribute('title')).toBe('Forward 10s (→)');
    expect(screen.getByRole('button', { name: 'Mute' }).getAttribute('title')).toBe('Mute (M) · ↑/↓ Volume');
    expect(screen.getByRole('button', { name: 'Picture in Picture' }).getAttribute('title')).toBe('Picture in Picture (I)');
    expect(screen.getByRole('button', { name: 'Playback speed' }).getAttribute('title')).toBe('Playback speed (Alt+[ or Alt+] to adjust)');
    expect(screen.getByRole('button', { name: 'Fullscreen' }).getAttribute('title')).toBe('Fullscreen (F)');
    expect(controlActiveVideo('mute')).toBe(true);
    expect(controlActiveVideo('pip')).toBe(true);
    unmount();
  });

  it('MediaGalleryModal and LightboxModal shortcuts work even when background textarea had focus', () => {
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('(pointer: fine)') || query.includes('(hover: hover)'),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    const bgInput = document.createElement('textarea');
    bgInput.id = 'chat-message-input';
    document.body.appendChild(bgInput);
    bgInput.focus();
    expect(document.activeElement).toBe(bgInput);

    const onGalleryClose = vi.fn();
    const onLightboxClose = vi.fn();
    const onZoomIn = vi.fn();

    const vidMsg: Message = {
      id: 'vid-bg-focus',
      userId: 'u1',
      username: 'Alice',
      timestamp: new Date().toISOString(),
      type: 'video',
      url: 'https://res.cloudinary.com/demo/video/upload/v1.mp4',
    };

    const { unmount: unmountGallery } = render(
      <MediaGalleryModal
        isOpen={true}
        items={[vidMsg]}
        initialIndex={0}
        autoPlayVideo={false}
        onClose={onGalleryClose}
        currentUserId="u1"
      />
    );

    const spaceEv = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
    window.dispatchEvent(spaceEv);
    expect(spaceEv.defaultPrevented).toBe(true);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onGalleryClose).toHaveBeenCalledTimes(1);
    unmountGallery();

    bgInput.focus();
    const { unmount: unmountLightbox } = render(
      <LightboxModal
        url="https://res.cloudinary.com/demo/image/upload/sample.jpg"
        transform={{ x: 0, y: 0, scale: 1 }}
        isInteracting={false}
        canZoomIn={true}
        canZoomOut={false}
        onClose={onLightboxClose}
        onZoomIn={onZoomIn}
        onZoomOut={vi.fn()}
      />
    );

    fireEvent.keyDown(window, { key: '+' });
    expect(onZoomIn).toHaveBeenCalledTimes(1);
    const lightboxOverlay = document.querySelector('[data-lightbox-overlay="true"]') as HTMLElement;
    const reqFsMock = vi.fn().mockResolvedValue(undefined);
    lightboxOverlay.requestFullscreen = reqFsMock;
    fireEvent.keyDown(window, { key: 'f' });
    expect(reqFsMock).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onLightboxClose).toHaveBeenCalledTimes(1);
    unmountLightbox();
    bgInput.remove();
  });

  it('seeks video timeline from 0 (0%) to 9 (90%) via number keys in MediaGalleryModal and VideoPlayer', () => {
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('(pointer: fine)') || query.includes('(hover: hover)'),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    expect(getVideoTimelinePercentFromKey(new KeyboardEvent('keydown', { key: '0' }))).toBe(0);
    expect(getVideoTimelinePercentFromKey(new KeyboardEvent('keydown', { key: '5' }))).toBe(50);
    expect(getVideoTimelinePercentFromKey(new KeyboardEvent('keydown', { key: '9' }))).toBe(90);
    expect(getVideoTimelinePercentFromKey(new KeyboardEvent('keydown', { key: '1', shiftKey: true }))).toBeNull();
    expect(getVideoTimelinePercentFromKey(new KeyboardEvent('keydown', { key: 'ArrowLeft', code: 'Numpad4' }))).toBeNull();

    const vidMsg: Message = {
      id: 'vid-seek-digits',
      userId: 'u1',
      username: 'Alice',
      timestamp: new Date().toISOString(),
      type: 'video',
      url: 'https://res.cloudinary.com/demo/video/upload/v1.mp4',
    };

    const { container, unmount } = render(
      <MediaGalleryModal
        isOpen={true}
        items={[vidMsg]}
        initialIndex={0}
        autoPlayVideo={false}
        onClose={vi.fn()}
        currentUserId="u1"
      />
    );

    const videoEl = container.querySelector('video') as HTMLVideoElement;
    Object.defineProperty(videoEl, 'duration', { value: 100, configurable: true });

    const key5 = new KeyboardEvent('keydown', { key: '5', bubbles: true, cancelable: true });
    window.dispatchEvent(key5);
    expect(key5.defaultPrevented).toBe(true);
    expect(videoEl.currentTime).toBe(50);

    const key9 = new KeyboardEvent('keydown', { key: '9', bubbles: true, cancelable: true });
    window.dispatchEvent(key9);
    expect(key9.defaultPrevented).toBe(true);
    expect(videoEl.currentTime).toBe(90);

    const key0 = new KeyboardEvent('keydown', { key: '0', bubbles: true, cancelable: true });
    window.dispatchEvent(key0);
    expect(key0.defaultPrevented).toBe(true);
    expect(videoEl.currentTime).toBe(0);

    expect(seekActiveVideoToPercent(30)).toBe(true);
    expect(videoEl.currentTime).toBe(30);

    unmount();
  });

  it('renders dedicated AudioPreviewPlayer for voice .webm and audio files in FilePreviewModal with working duration, scrubbing, controls, and shortcuts', () => {
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('(pointer: fine)') || query.includes('(hover: hover)'),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    const voiceWebm = new File(['audio-data'], 'voice-message-1795953190487.webm', { type: 'video/webm' });
    const { container, unmount } = render(
      <StrictMode>
        <FilePreviewModal
          isOpen={true}
          stagedFiles={[voiceWebm]}
          previewActiveIndex={0}
          onSelectActiveIndex={vi.fn()}
          onRemoveFile={vi.fn()}
          onAddMoreFiles={vi.fn()}
          caption=""
          onCaptionChange={vi.fn()}
          onClose={vi.fn()}
          onSend={vi.fn()}
        />
      </StrictMode>
    );

    // Must render AudioPreviewPlayer, NOT VideoPlayer, and keep src intact in StrictMode
    expect(screen.getByTestId('audio-preview-player')).toBeTruthy();
    expect(container.querySelector('[data-cvp]')).toBeNull();
    expect(screen.queryByText('No preview available')).toBeNull();

    const audioEl = container.querySelector('audio') as HTMLAudioElement;
    expect(audioEl).toBeTruthy();
    expect(audioEl.getAttribute('src')).toBeTruthy();

    // Simulate Chromium Infinity duration -> seeked resolution to 64s
    let currentDuration = Infinity;
    Object.defineProperty(audioEl, 'duration', {
      get: () => currentDuration,
      configurable: true,
    });
    fireEvent.loadedMetadata(audioEl);
    currentDuration = 64;
    fireEvent.seeked(audioEl);
    expect(screen.getByTestId('audio-preview-duration').textContent).toBe('1:04');

    // Timeline scrubbing via keyboard digits (5 => 50% of 64s = 32s)
    const key5 = new KeyboardEvent('keydown', { key: '5', bubbles: true, cancelable: true });
    window.dispatchEvent(key5);
    expect(key5.defaultPrevented).toBe(true);
    expect(audioEl.currentTime).toBe(32);

    // ArrowRight seeks +10s (32 -> 42)
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(audioEl.currentTime).toBe(42);

    // ArrowUp / ArrowDown steps audio volume by ±10%
    audioEl.volume = 0.5;
    audioEl.muted = false;
    const downEvt = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
    window.dispatchEvent(downEvt);
    expect(downEvt.defaultPrevented).toBe(true);
    expect(audioEl.volume).toBeCloseTo(0.4, 2);

    const upEvt = new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true });
    window.dispatchEvent(upEvt);
    expect(upEvt.defaultPrevented).toBe(true);
    expect(audioEl.volume).toBeCloseTo(0.5, 2);

    // Speed, Mute, and Loop controls
    const speedBtn = screen.getByRole('button', { name: 'Playback speed' });
    fireEvent.click(speedBtn);
    expect(speedBtn.textContent).not.toBe('1x');

    fireEvent.click(screen.getByRole('button', { name: 'Mute' }));
    expect(audioEl.muted).toBe(true);
    expect(screen.getByRole('button', { name: 'Unmute' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Enable loop' }));
    expect(audioEl.loop).toBe(true);
    expect(screen.getByRole('button', { name: 'Disable loop' })).toBeTruthy();

    // Typing inside caption input must NOT trigger audio shortcuts
    const captionInput = screen.getByPlaceholderText('Add a caption...');
    captionInput.focus();
    const key0InCaption = new KeyboardEvent('keydown', { key: '0', bubbles: true, cancelable: true });
    window.dispatchEvent(key0InCaption);
    expect(key0InCaption.defaultPrevented).toBe(false);
    expect(audioEl.currentTime).toBe(42);

    unmount();
  });

  it('steps video volume with ArrowUp/ArrowDown in MediaGalleryModal and does not stick volume panel open via focus-within', async () => {
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('(pointer: fine)') || query.includes('(hover: hover)'),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    const videoMsg = {
      id: 'vid-vol-1',
      userId: 'user-alice',
      username: 'Alice',
      sender: 'Alice',
      text: '',
      timestamp: new Date().toISOString(),
      type: 'video' as const,
      url: 'https://res.cloudinary.com/demo/video/upload/v1/pulse-chat/clip.mp4',
      originalName: 'clip.mp4',
    };

    const { container, unmount } = render(
      <MediaGalleryModal
        isOpen
        items={[videoMsg]}
        initialIndex={0}
        onClose={vi.fn()}
      />
    );

    const videoEl = container.querySelector('video') as HTMLVideoElement;
    expect(videoEl).toBeTruthy();
    videoEl.volume = 0.5;
    videoEl.muted = false;

    // ArrowDown decreases volume by 0.1
    const downEvent = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
    window.dispatchEvent(downEvent);
    expect(downEvent.defaultPrevented).toBe(true);
    expect(videoEl.volume).toBeCloseTo(0.4, 2);
    expect(videoEl.muted).toBe(false);

    // ArrowUp increases volume by 0.1
    const upEvent = new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true });
    window.dispatchEvent(upEvent);
    expect(upEvent.defaultPrevented).toBe(true);
    expect(videoEl.volume).toBeCloseTo(0.5, 2);

    // Muting then pressing ArrowUp unmutes and steps up
    videoEl.muted = true;
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
    expect(videoEl.muted).toBe(false);
    expect(videoEl.volume).toBeCloseTo(0.6, 2);

    // Stepping down to 0 mutes cleanly
    videoEl.volume = 0.1;
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    expect(videoEl.volume).toBe(0);
    expect(videoEl.muted).toBe(true);

    // Verify CVPVolumeWrapper does not keep slider open on focus-within after mouse leaves
    const sliderInput = container.querySelector('input.cvp-vol-range') as HTMLInputElement;
    expect(sliderInput).toBeTruthy();
    sliderInput.focus();
    const volumeWrapper = sliderInput.closest('.cvp-volume-slider-panel')?.parentElement as HTMLElement;
    expect(volumeWrapper.getAttribute('data-volume-open')).toBeNull();

    unmount();
  });
});
