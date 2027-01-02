import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { AppearanceTab } from './AppearanceTab';
import {
  CHAT_FONT_OPTIONS,
  ensureChatFontLoaded,
  getChatFontCssVars,
  resolveChatFont,
} from '../../../shared/chatFonts';
import { routeIncomingWsMessage, type WsMessageRouterContext } from '../../../chat/hooks/wsMessageRouter';
import type { AdminController } from '../../hooks';

const makeAdmin = (roomId = 'me'): AdminController =>
  ({
    apiUrl: 'https://api.example.com',
    apiHeaders: () => ({
      'x-admin-password': 'pw',
      'x-room-id': roomId,
      'Content-Type': 'application/json',
    }),
    roomId,
  }) as unknown as AdminController;

describe('AppearanceTab & chatFonts', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
    document.head.querySelectorAll('link[id^="pulse-chat-font-"]').forEach((el) => el.remove());
  });

  afterEach(() => {
    global.fetch = originalFetch;
    cleanup();
  });

  it('safely resolves font IDs and loads Google Fonts idempotently only for allowlisted fonts', () => {
    expect(resolveChatFont('__proto__').id).toBe('default');
    expect(resolveChatFont('constructor').id).toBe('default');
    expect(resolveChatFont('cursive').id).toBe('cursive');
    expect(resolveChatFont('cursive').googleFontsUrl).toContain('https://fonts.googleapis.com/');

    ensureChatFontLoaded('default');
    ensureChatFontLoaded('system');
    expect(document.head.querySelectorAll('link[id^="pulse-chat-font-"]')).toHaveLength(0);

    ensureChatFontLoaded('cursive');
    ensureChatFontLoaded('cursive');
    const links = document.head.querySelectorAll('#pulse-chat-font-cursive');
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute('href')).toContain('Courgette');
    expect(getChatFontCssVars('cursive')['--chat-font-scale']).toBe('1.06');
    expect(getChatFontCssVars('cursive')['--chat-font-weight']).toBe('400');
    expect(getChatFontCssVars('cursive')['--chat-font-style']).toBe('normal');
    expect(getChatFontCssVars('cursive', true, true)['--chat-font-weight']).toBe('700');
    expect(getChatFontCssVars('cursive', true, true)['--chat-font-style']).toBe('italic');

    // Stale stylesheet link (e.g. left over during Vite HMR) must be refreshed in place
    links[0].setAttribute('href', 'https://fonts.googleapis.com/css2?family=Lobster+Two:ital@1&display=swap');
    ensureChatFontLoaded('cursive');
    const refreshedLinks = document.head.querySelectorAll('#pulse-chat-font-cursive');
    expect(refreshedLinks).toHaveLength(1);
    expect(refreshedLinks[0].getAttribute('href')).toBe(resolveChatFont('cursive').googleFontsUrl);
  });

  it('applies room_font_updated for custom alias and case-mismatched URLs using canonicalRoomIdRef', () => {
    const setChatFont = vi.fn();
    const setChatFontBold = vi.fn();
    const setChatFontItalic = vi.fn();
    const canonicalRoomIdRef = { current: null as string | null };
    const ctx = {
      ws: { current: null },
      roomId: 'My_Cool_Alias',
      isRoomJoinedRef: { current: false },
      setIsRoomJoined: vi.fn(),
      setChatFont,
      setChatFontBold,
      setChatFontItalic,
      canonicalRoomIdRef,
      pendingOutgoingQueueRef: { current: [] },
    } as unknown as WsMessageRouterContext;

    // auth_success binds the canonical room ID from the server
    routeIncomingWsMessage(
      ctx,
      JSON.stringify({
        type: 'auth_success',
        roomId: 'canonical_abc123',
        chatFont: 'lora',
        chatFontBold: true,
        chatFontItalic: false,
      })
    );
    expect(canonicalRoomIdRef.current).toBe('canonical_abc123');
    expect(setChatFont).toHaveBeenCalledWith('lora');
    expect(setChatFontBold).toHaveBeenCalledWith(true);
    expect(setChatFontItalic).toHaveBeenCalledWith(false);

    // Broadcast with canonical ID updates even though URL used alias
    routeIncomingWsMessage(
      ctx,
      JSON.stringify({
        type: 'room_font_updated',
        roomId: 'canonical_abc123',
        chatFont: 'cursive',
        chatFontBold: false,
        chatFontItalic: true,
      })
    );
    expect(setChatFont).toHaveBeenCalledWith('cursive');
    expect(setChatFontBold).toHaveBeenCalledWith(false);
    expect(setChatFontItalic).toHaveBeenCalledWith(true);

    // Cross-room spoofed broadcast must be ignored
    setChatFont.mockClear();
    setChatFontBold.mockClear();
    setChatFontItalic.mockClear();
    routeIncomingWsMessage(
      ctx,
      JSON.stringify({
        type: 'room_font_updated',
        roomId: 'other_room_xyz',
        chatFont: 'jetbrains-mono',
        chatFontBold: true,
        chatFontItalic: true,
      })
    );
    expect(setChatFont).not.toHaveBeenCalled();
    expect(setChatFontBold).not.toHaveBeenCalled();
    expect(setChatFontItalic).not.toHaveBeenCalled();
  });

  it('renders all 8 font options, toggles Bold & Italic switches, updates live preview, and saves', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          roomId: 'me',
          chatFont: 'default',
          chatFontBold: false,
          chatFontItalic: false,
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          roomId: 'me',
          chatFont: 'cursive',
          chatFontBold: true,
          chatFontItalic: true,
        }),
      });
    global.fetch = fetchMock as any;

    render(<AppearanceTab admin={makeAdmin('me')} />);

    await waitFor(() => {
      expect(screen.getByText('Active: Modern Sans')).toBeInTheDocument();
    });

    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(CHAT_FONT_OPTIONS.length);

    const cursiveCard = screen.getByRole('radio', { name: /Courgette/i });
    await waitFor(() => {
      expect(cursiveCard).not.toBeDisabled();
    });
    fireEvent.click(cursiveCard);

    const boldSwitch = screen.getByRole('switch', { name: /Bold text style/i });
    const italicSwitch = screen.getByRole('switch', { name: /Italic text style/i });
    fireEvent.click(boldSwitch);
    fireEvent.click(italicSwitch);

    expect(boldSwitch).toHaveAttribute('aria-checked', 'true');
    expect(italicSwitch).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText('Unsaved change')).toBeInTheDocument();
    expect(screen.getByText(/Live Preview · Courgette · Bold \+ Italic/i)).toBeInTheDocument();

    const saveBtn = screen.getByRole('button', { name: 'Save Font' });
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('Courgette · Bold + Italic');
    });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.example.com/api/admin/room-font',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({
          chatFont: 'cursive',
          chatFontBold: true,
          chatFontItalic: true,
        }),
      })
    );
    expect(screen.getByRole('button', { name: 'Reset to Default' })).toBeInTheDocument();
    const previewSparkle = document.querySelector('.emoji-inline');
    expect(previewSparkle?.textContent).toBe('✨');
  });
});
