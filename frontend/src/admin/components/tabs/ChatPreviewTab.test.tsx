import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { ChatPreviewTab } from './ChatPreviewTab';
import type { AdminController } from '../../hooks';

const makeAdmin = (roomId = 'quietmeadow4821'): AdminController =>
  ({
    apiUrl: 'https://api.example.com',
    apiHeaders: () => ({
      'x-admin-password': 'pw',
      'x-room-id': roomId,
      'Content-Type': 'application/json',
    }),
    roomId,
  }) as unknown as AdminController;

describe('ChatPreviewTab', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    cleanup();
  });

  it('renders read-only messages with separate TesterA and TesterB headers and sender spacing', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        messages: [
          {
            id: 'm1',
            userId: 'mxu665',
            username: 'TesterA',
            type: 'text',
            text: '안녕하세요! 테스트 메시지 1',
            timestamp: '2026-12-19T08:43:24.000Z',
          },
          {
            id: 'm2',
            userId: 'mxu665',
            username: 'TesterB',
            type: 'text',
            text: '두 번째 테스트 메시지입니다.\n줄바꿈 확인',
            timestamp: '2026-12-19T08:44:25.000Z',
          },
        ],
        hasMore: false,
        oldestCursor: '2026-12-19T08:43:24.000Z',
        pinnedMessages: [],
      }),
    }) as any;

    const { container } = render(<ChatPreviewTab admin={makeAdmin()} />);

    await waitFor(() => {
      expect(screen.getByText('TesterA')).toBeInTheDocument();
      expect(screen.getByText('TesterB')).toBeInTheDocument();
    });

    expect(screen.getByText('Read-only')).toBeInTheDocument();
    expect(screen.getByText('2 messages')).toBeInTheDocument();
    expect((container.querySelector('#m2') as HTMLElement).style.marginTop).toBe('10px');
    // No message action buttons in read-only mode
    expect(screen.queryByRole('button', { name: /message actions/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /add reaction/i })).not.toBeInTheDocument();
  });

  it('renders empty state when room has no messages', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ messages: [], hasMore: false, oldestCursor: null, pinnedMessages: [] }),
    }) as any;

    render(<ChatPreviewTab admin={makeAdmin()} />);

    await waitFor(() => {
      expect(screen.getByText('No messages in this room yet.')).toBeInTheDocument();
    });
  });

  it('shows error banner on failure and recovers on Retry', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({ error: 'Database temporarily unavailable.' }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          messages: [
            {
              id: 'm1',
              userId: 'u1',
              username: 'Alice',
              type: 'text',
              text: 'Recovered message',
              timestamp: '2026-12-19T08:43:24.000Z',
            },
          ],
          hasMore: false,
          oldestCursor: null,
          pinnedMessages: [],
        }),
      });
    global.fetch = fetchMock as any;

    render(<ChatPreviewTab admin={makeAdmin()} />);

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Database temporarily unavailable.');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    await waitFor(() => {
      expect(screen.getByText('Recovered message')).toBeInTheDocument();
    });
  });

  it('loads older messages and deduplicates overlapping IDs', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          messages: [
            {
              id: 'm2',
              userId: 'u1',
              username: 'Alice',
              type: 'text',
              text: 'Second msg',
              timestamp: '2026-12-19T08:44:00.000Z',
            },
          ],
          hasMore: true,
          oldestCursor: '2026-12-19T08:44:00.000Z',
          pinnedMessages: [],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          messages: [
            {
              id: 'm1',
              userId: 'u1',
              username: 'Alice',
              type: 'text',
              text: 'First msg',
              timestamp: '2026-12-19T08:43:00.000Z',
            },
            {
              id: 'm2',
              userId: 'u1',
              username: 'Alice',
              type: 'text',
              text: 'Second msg duplicate',
              timestamp: '2026-12-19T08:44:00.000Z',
            },
          ],
          hasMore: false,
          oldestCursor: '2026-12-19T08:43:00.000Z',
          pinnedMessages: [],
        }),
      });
    global.fetch = fetchMock as any;

    render(<ChatPreviewTab admin={makeAdmin()} />);

    const loadOlderBtn = await screen.findByRole('button', { name: 'Load older messages' });
    fireEvent.click(loadOlderBtn);

    await waitFor(() => {
      expect(screen.getByText('First msg')).toBeInTheDocument();
    });
    expect(screen.getByText('2 messages')).toBeInTheDocument();
    expect(screen.queryByText('Second msg duplicate')).not.toBeInTheDocument();
  });

  it('opens read-only lightbox when clicking an image and closes on Escape', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        messages: [
          {
            id: 'img1',
            userId: 'u1',
            username: 'Alice',
            type: 'image',
            url: 'https://res.cloudinary.com/demo/image/upload/sample.jpg',
            timestamp: '2026-12-19T08:43:24.000Z',
          },
        ],
        hasMore: false,
        oldestCursor: null,
        pinnedMessages: [],
      }),
    }) as any;

    render(<ChatPreviewTab admin={makeAdmin()} />);

    const img = await screen.findByRole('img');
    fireEvent.click(img);

    const dialog = await screen.findByRole('dialog', { name: 'Image preview' });
    expect(dialog).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Image preview' })).not.toBeInTheDocument();
    });
  });

  it('does not allow horizontal swipe-to-reply transform on messages in read-only preview', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        messages: [
          {
            id: 'swipe1',
            userId: 'u1',
            username: 'Alice',
            type: 'text',
            text: 'No swipe in preview',
            timestamp: '2026-12-19T08:43:24.000Z',
          },
        ],
        hasMore: false,
        oldestCursor: null,
        pinnedMessages: [],
      }),
    }) as any;

    const { container } = render(<ChatPreviewTab admin={makeAdmin()} />);
    await screen.findByText('No swipe in preview');

    const row = container.querySelector('[data-message-id="swipe1"]') as HTMLElement;
    expect(row).toBeTruthy();

    fireEvent.pointerDown(row, { clientX: 20, clientY: 50, pointerId: 1, button: 0, buttons: 1, isPrimary: true });
    fireEvent.pointerMove(row, { clientX: 100, clientY: 50, pointerId: 1, button: 0, buttons: 1, isPrimary: true });
    fireEvent.pointerUp(row, { clientX: 100, clientY: 50, pointerId: 1, button: 0, buttons: 0, isPrimary: true });

    expect(row.style.transform).toBe('');
  });
});
