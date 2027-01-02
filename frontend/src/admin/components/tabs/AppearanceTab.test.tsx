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
    expect(links[0].getAttribute('href')).toContain('Dancing+Script');
    expect(getChatFontCssVars('cursive')['--chat-font-scale']).toBe('1.18');
  });

  it('applies room_font_updated for custom alias and case-mismatched URLs using canonicalRoomIdRef', () => {
    const setChatFont = vi.fn();
    const canonicalRoomIdRef = { current: null as string | null };
    const ctx = {
      ws: { current: null },
      roomId: 'My_Cool_Alias',
      isRoomJoinedRef: { current: false },
      setIsRoomJoined: vi.fn(),
      setChatFont,
      canonicalRoomIdRef,
      pendingOutgoingQueueRef: { current: [] },
    } as unknown as WsMessageRouterContext;

    // auth_success binds the canonical room ID from the server
    routeIncomingWsMessage(
      ctx,
      JSON.stringify({ type: 'auth_success', roomId: 'canonical_abc123', chatFont: 'lora' })
    );
    expect(canonicalRoomIdRef.current).toBe('canonical_abc123');
    expect(setChatFont).toHaveBeenCalledWith('lora');

    // Broadcast with canonical ID updates even though URL used alias
    routeIncomingWsMessage(
      ctx,
      JSON.stringify({ type: 'room_font_updated', roomId: 'canonical_abc123', chatFont: 'cursive' })
    );
    expect(setChatFont).toHaveBeenCalledWith('cursive');

    // Cross-room spoofed broadcast must be ignored
    setChatFont.mockClear();
    routeIncomingWsMessage(
      ctx,
      JSON.stringify({ type: 'room_font_updated', roomId: 'other_room_xyz', chatFont: 'jetbrains-mono' })
    );
    expect(setChatFont).not.toHaveBeenCalled();
  });

  it('renders all 8 font options, updates live preview, and saves selected cursive font', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ roomId: 'me', chatFont: 'default' }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ success: true, roomId: 'me', chatFont: 'cursive' }),
      });
    global.fetch = fetchMock as any;

    render(<AppearanceTab admin={makeAdmin('me')} />);

    await waitFor(() => {
      expect(screen.getByText('Active: Modern Sans')).toBeInTheDocument();
    });

    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(CHAT_FONT_OPTIONS.length);

    const cursiveCard = screen.getByRole('radio', { name: /Dancing Script/i });
    await waitFor(() => {
      expect(cursiveCard).not.toBeDisabled();
    });
    fireEvent.click(cursiveCard);

    expect(screen.getByText('Unsaved change')).toBeInTheDocument();
    expect(screen.getByText(/Live Preview · Dancing Script/i)).toBeInTheDocument();

    const saveBtn = screen.getByRole('button', { name: 'Save Font' });
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('Dancing Script');
    });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.example.com/api/admin/room-font',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ chatFont: 'cursive' }),
      })
    );
    expect(screen.getByRole('button', { name: 'Reset to Default' })).toBeInTheDocument();
  });
});
