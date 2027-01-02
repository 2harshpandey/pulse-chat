const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const express = require('express');
const mongoose = require('mongoose');

const Message = require('../models/message');
const Room = require('../models/room');
const ChatState = require('../models/chatState');
const { getRoomState } = require('../state');
const createAdminMessagesRouter = require('../routes/admin/messages');

describe('GET /api/admin/chat-preview', () => {
  let server;
  let baseUrl;
  let origAdminPassword;
  let origFind;
  let origRoomFind;
  let origChatStateFindOne;
  let origReadyState;

  beforeEach(async () => {
    origAdminPassword = process.env.ADMIN_PASSWORD;
    process.env.ADMIN_PASSWORD = 'super-secret-test-password';

    origReadyState = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
    Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });

    origFind = Message.find;
    origRoomFind = Room.findByIdOrAlias;
    origChatStateFindOne = ChatState.findOne;
    ChatState.findOne = () => ({
      select: () => ({
        lean: async () => ({ chatFont: 'default' }),
      }),
    });
    Room.findByIdOrAlias = async (id) => (id === 'quietmeadow4821' ? { id: 'quietmeadow4821', isPrivate: true } : null);

    const router = createAdminMessagesRouter(null, {
      broadcastToAdmins: () => {},
      broadcast: () => {},
    });
    const app = express();
    app.use(express.json());
    app.use('/', router);

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  afterEach(async () => {
    process.env.ADMIN_PASSWORD = origAdminPassword;
    Message.find = origFind;
    Room.findByIdOrAlias = origRoomFind;
    ChatState.findOne = origChatStateFindOne;
    if (origReadyState) {
      Object.defineProperty(mongoose.connection, 'readyState', origReadyState);
    }
    const rs = getRoomState('quietmeadow4821');
    rs.pinnedMessages = [];
    rs.chatFont = 'default';
    rs.chatFontLoaded = false;
    await new Promise((resolve) => server.close(resolve));
  });

  it('rejects unauthenticated requests', async () => {
    const res = await fetch(`${baseUrl}/api/admin/chat-preview`, {
      headers: { 'x-room-id': 'quietmeadow4821' },
    });
    assert.strictEqual(res.status, 401);
  });

  it('returns sanitized public messages in chronological order, strips deleted content, and filters expired pins', async () => {
    let capturedQuery = null;
    const docs = [
      {
        id: 'm2',
        roomId: 'quietmeadow4821',
        userId: 'u1',
        username: 'TesterB',
        type: 'text',
        text: 'secret deleted text',
        url: 'https://example.com/secret.png',
        originalName: 'secret.png',
        isDeleted: true,
        deletedBy: 'admin',
        createdAt: new Date('2026-12-19T08:44:25.000Z'),
        timestamp: new Date('2026-12-19T08:44:25.000Z'),
        reactions: new Map(),
      },
      {
        id: 'm1',
        roomId: 'quietmeadow4821',
        userId: 'u1',
        username: 'TesterA',
        type: 'text',
        text: '안녕하세요!',
        isDeleted: false,
        createdAt: new Date('2026-12-19T08:43:24.000Z'),
        timestamp: new Date('2026-12-19T08:43:24.000Z'),
        reactions: new Map(),
      },
    ];

    Message.find = (q) => {
      capturedQuery = q;
      return {
        sort: () => ({
          limit: () => ({
            lean: async () => docs,
          }),
        }),
      };
    };

    getRoomState('quietmeadow4821').pinnedMessages = [
      { id: 'm1', expiresAt: new Date(Date.now() + 60_000).toISOString() },
      { id: 'expired-pin', expiresAt: new Date(Date.now() - 60_000).toISOString() },
    ];

    const res = await fetch(`${baseUrl}/api/admin/chat-preview?limit=10`, {
      headers: {
        'x-admin-password': process.env.ADMIN_PASSWORD,
        'x-room-id': 'quietmeadow4821',
      },
    });
    assert.strictEqual(res.status, 200);
    const body = await res.json();

    assert.strictEqual(capturedQuery.roomId, 'quietmeadow4821');
    assert.strictEqual(body.hasMore, false);
    assert.strictEqual(body.messages.length, 2);
    assert.strictEqual(body.messages[0].id, 'm1');
    assert.strictEqual(body.messages[0].text, '안녕하세요!');
    assert.strictEqual(body.messages[1].id, 'm2');
    assert.strictEqual(body.messages[1].text, undefined);
    assert.strictEqual(body.messages[1].url, undefined);
    assert.strictEqual(body.messages[1].originalName, undefined);
    assert.deepStrictEqual(body.pinnedMessages, [{ id: 'm1' }]);
  });

  it('rejects malformed before cursor and array limit parameters', async () => {
    const resBadBefore = await fetch(`${baseUrl}/api/admin/chat-preview?before=not-a-date`, {
      headers: {
        'x-admin-password': process.env.ADMIN_PASSWORD,
        'x-room-id': 'quietmeadow4821',
      },
    });
    assert.strictEqual(resBadBefore.status, 400);

    const resArrayBefore = await fetch(`${baseUrl}/api/admin/chat-preview?before=a&before=b`, {
      headers: {
        'x-admin-password': process.env.ADMIN_PASSWORD,
        'x-room-id': 'quietmeadow4821',
      },
    });
    assert.strictEqual(resArrayBefore.status, 400);

    const resArrayLimit = await fetch(`${baseUrl}/api/admin/chat-preview?limit=1&limit=2`, {
      headers: {
        'x-admin-password': process.env.ADMIN_PASSWORD,
        'x-room-id': 'quietmeadow4821',
      },
    });
    assert.strictEqual(resArrayLimit.status, 400);
  });

  it('computes hasMore and oldestCursor when more than limit docs exist', async () => {
    const docs = [
      { id: 'm3', roomId: 'quietmeadow4821', userId: 'u1', username: 'A', type: 'text', text: '3', createdAt: new Date('2026-12-19T08:45:00.000Z'), timestamp: new Date('2026-12-19T08:45:00.000Z') },
      { id: 'm2', roomId: 'quietmeadow4821', userId: 'u1', username: 'A', type: 'text', text: '2', createdAt: new Date('2026-12-19T08:44:00.000Z'), timestamp: new Date('2026-12-19T08:44:00.000Z') },
      { id: 'm1', roomId: 'quietmeadow4821', userId: 'u1', username: 'A', type: 'text', text: '1', createdAt: new Date('2026-12-19T08:43:00.000Z'), timestamp: new Date('2026-12-19T08:43:00.000Z') },
    ];

    let capturedLimit = null;
    Message.find = () => ({
      sort: () => ({
        limit: (n) => {
          capturedLimit = n;
          return { lean: async () => docs };
        },
      }),
    });

    const res = await fetch(`${baseUrl}/api/admin/chat-preview?limit=2`, {
      headers: {
        'x-admin-password': process.env.ADMIN_PASSWORD,
        'x-room-id': 'quietmeadow4821',
      },
    });
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.strictEqual(capturedLimit, 3);
    assert.strictEqual(body.hasMore, true);
    assert.strictEqual(body.messages.length, 2);
    assert.strictEqual(body.messages[0].id, 'm2');
    assert.strictEqual(body.messages[1].id, 'm3');
    assert.strictEqual(body.oldestCursor, '2026-12-19T08:44:00.000Z');
  });
});
