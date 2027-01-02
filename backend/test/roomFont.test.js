const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const express = require('express');
const mongoose = require('mongoose');

const ChatState = require('../models/chatState');
const Room = require('../models/room');
const AuditLog = require('../models/auditLog');
const { getRoomState, pruneStaleState, roomStates } = require('../state');
const { validateChatFontId, sanitizeChatFontId, DEFAULT_CHAT_FONT } = require('../fonts');
const createAdminRoomsRouter = require('../routes/admin/rooms');

describe('Per-room Chat Font API & Security', () => {
  let server;
  let baseUrl;
  let origAdminPassword;
  let origReadyState;
  let origChatStateFindOne;
  let origChatStateUpdate;
  let origRoomFind;
  let origAuditCreate;
  let sentToClients;
  let adminBroadcasts;
  let fakeWss;

  beforeEach(async () => {
    origAdminPassword = process.env.ADMIN_PASSWORD;
    process.env.ADMIN_PASSWORD = 'super-secret-font-test-pw';

    origReadyState = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
    Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });

    origChatStateFindOne = ChatState.findOne;
    origChatStateUpdate = ChatState.findOneAndUpdate;
    origRoomFind = Room.findByIdOrAlias;
    origAuditCreate = AuditLog.create;
    AuditLog.create = async (doc) => ({ _id: 'audit-font-1', ...doc });
    Room.findByIdOrAlias = async (id) =>
      id === 'quietmeadow4821' ? { id: 'quietmeadow4821', isPrivate: true } : null;

    sentToClients = [];
    adminBroadcasts = [];
    fakeWss = {
      clients: new Set([
        {
          readyState: 1,
          isAdmin: false,
          roomId: 'me',
          send: (data) => sentToClients.push({ room: 'me', data: JSON.parse(data) }),
        },
        {
          readyState: 1,
          isAdmin: false,
          roomId: 'other-room',
          send: (data) => sentToClients.push({ room: 'other-room', data: JSON.parse(data) }),
        },
        {
          readyState: 1,
          isAdmin: true,
          roomId: 'me',
          send: (data) => sentToClients.push({ room: 'me-admin', data: JSON.parse(data) }),
        },
      ]),
    };

    const router = createAdminRoomsRouter(fakeWss, {
      broadcastToAdmins: (roomId, type, data) => adminBroadcasts.push({ roomId, type, data }),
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
    ChatState.findOne = origChatStateFindOne;
    ChatState.findOneAndUpdate = origChatStateUpdate;
    Room.findByIdOrAlias = origRoomFind;
    AuditLog.create = origAuditCreate;
    if (origReadyState) {
      Object.defineProperty(mongoose.connection, 'readyState', origReadyState);
    }
    getRoomState('me').chatFont = DEFAULT_CHAT_FONT;
    getRoomState('me').chatFontBold = false;
    getRoomState('me').chatFontItalic = false;
    getRoomState('quietmeadow4821').chatFont = DEFAULT_CHAT_FONT;
    getRoomState('quietmeadow4821').chatFontBold = false;
    getRoomState('quietmeadow4821').chatFontItalic = false;
    await new Promise((resolve) => server.close(resolve));
  });

  it('validates font IDs strictly against the allowlist and rejects prototype/injection keys', () => {
    assert.strictEqual(validateChatFontId('default'), 'default');
    assert.strictEqual(validateChatFontId('cursive'), 'cursive');
    assert.strictEqual(validateChatFontId('jetbrains-mono'), 'jetbrains-mono');
    assert.strictEqual(validateChatFontId('__proto__'), null);
    assert.strictEqual(validateChatFontId('constructor'), null);
    assert.strictEqual(validateChatFontId('toString'), null);
    assert.strictEqual(validateChatFontId('Arial; background:url(javascript:alert(1))'), null);
    assert.strictEqual(validateChatFontId('<script>alert(1)</script>'), null);
    assert.strictEqual(validateChatFontId(123), null);
    assert.strictEqual(validateChatFontId({}), null);
    assert.strictEqual(sanitizeChatFontId('unknown-font'), DEFAULT_CHAT_FONT);
  });

  it('rejects unauthenticated GET and PUT /api/admin/room-font', async () => {
    const resGet = await fetch(`${baseUrl}/api/admin/room-font`, { headers: { 'x-room-id': 'me' } });
    assert.strictEqual(resGet.status, 401);

    const resPut = await fetch(`${baseUrl}/api/admin/room-font`, {
      method: 'PUT',
      headers: { 'x-room-id': 'me', 'Content-Type': 'application/json' },
      body: JSON.stringify({ chatFont: 'cursive' }),
    });
    assert.strictEqual(resPut.status, 401);
  });

  it('rejects invalid font payloads on PUT /api/admin/room-font with 400', async () => {
    const badPayloads = [
      { chatFont: 'invalid-font' },
      { chatFont: '__proto__' },
      { chatFont: 'cursive; color: red' },
      { chatFont: ['cursive'] },
      { chatFont: 42 },
      { chatFont: 'default', chatFontBold: 'true' },
      { chatFont: 'default', chatFontItalic: 1 },
      {},
    ];

    for (const payload of badPayloads) {
      const res = await fetch(`${baseUrl}/api/admin/room-font`, {
        method: 'PUT',
        headers: {
          'x-admin-password': process.env.ADMIN_PASSWORD,
          'x-room-id': 'me',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });
      assert.strictEqual(res.status, 400, `Expected 400 for payload ${JSON.stringify(payload)}`);
    }
  });

  it('updates /me font with bold and italic flags via super admin, logs activity only, and broadcasts strictly to that room', async () => {
    let savedDoc = null;
    let auditCreated = false;
    ChatState.findOneAndUpdate = (filter, update) => {
      savedDoc = { filter, update };
      return {
        lean: async () => ({
          roomId: filter.roomId,
          chatFont: 'default',
          chatFontBold: false,
          chatFontItalic: false,
        }),
      };
    };
    AuditLog.create = async () => {
      auditCreated = true;
      return { _id: 'should-not-exist' };
    };

    const res = await fetch(`${baseUrl}/api/admin/room-font`, {
      method: 'PUT',
      headers: {
        'x-admin-password': process.env.ADMIN_PASSWORD,
        'x-room-id': 'me',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        chatFont: 'cursive',
        chatFontBold: true,
        chatFontItalic: true,
        roomId: 'other-room',
      }),
    });

    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.strictEqual(body.success, true);
    assert.strictEqual(body.roomId, 'me');
    assert.strictEqual(body.chatFont, 'cursive');
    assert.strictEqual(body.chatFontBold, true);
    assert.strictEqual(body.chatFontItalic, true);

    // Never trusts client-supplied roomId in body (no IDOR)
    assert.strictEqual(savedDoc.filter.roomId, 'me');
    assert.strictEqual(savedDoc.update.$set.chatFont, 'cursive');
    assert.strictEqual(savedDoc.update.$set.chatFontBold, true);
    assert.strictEqual(savedDoc.update.$set.chatFontItalic, true);
    assert.strictEqual(getRoomState('me').chatFont, 'cursive');
    assert.strictEqual(getRoomState('me').chatFontBold, true);
    assert.strictEqual(getRoomState('me').chatFontItalic, true);
    assert.strictEqual(getRoomState('other-room').chatFont, DEFAULT_CHAT_FONT);

    // Broadcast font update strictly to non-admin clients in 'me'
    assert.deepStrictEqual(sentToClients, [
      {
        room: 'me',
        data: {
          type: 'room_font_updated',
          chatFont: 'cursive',
          chatFontBold: true,
          chatFontItalic: true,
          roomId: 'me',
        },
      },
    ]);

    // Emits Live Activity ONLY (never writes cosmetic font change to security Audit Logs)
    assert.strictEqual(auditCreated, false);
    assert.deepStrictEqual(
      adminBroadcasts.map((b) => ({ roomId: b.roomId, type: b.type })),
      [{ roomId: 'me', type: 'activity' }]
    );
    assert.ok(adminBroadcasts[0].data.includes('bold+italic'));
  });

  it('masks Super Admin identity in custom room Live Activity when updating a custom room font', async () => {
    ChatState.findOneAndUpdate = (filter) => ({
      lean: async () => ({ roomId: filter.roomId, chatFont: 'default' }),
    });

    const res = await fetch(`${baseUrl}/api/admin/room-font`, {
      method: 'PUT',
      headers: {
        'x-admin-password': process.env.ADMIN_PASSWORD,
        'x-room-id': 'quietmeadow4821',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ chatFont: 'lora' }),
    });

    assert.strictEqual(res.status, 200);
    assert.strictEqual(adminBroadcasts.length, 1);
    assert.strictEqual(adminBroadcasts[0].roomId, 'quietmeadow4821');
    assert.strictEqual(adminBroadcasts[0].type, 'activity');
    assert.ok(!adminBroadcasts[0].data.toLowerCase().includes('super admin'));
  });

  it('skips duplicate activity and audit logs when saving the already-active font', async () => {
    let auditCreated = false;
    ChatState.findOneAndUpdate = (filter) => ({
      lean: async () => ({ roomId: filter.roomId, chatFont: 'cursive' }),
    });
    AuditLog.create = async () => {
      auditCreated = true;
      return { _id: 'should-not-exist' };
    };

    const res = await fetch(`${baseUrl}/api/admin/room-font`, {
      method: 'PUT',
      headers: {
        'x-admin-password': process.env.ADMIN_PASSWORD,
        'x-room-id': 'me',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ chatFont: 'cursive' }),
    });

    assert.strictEqual(res.status, 200);
    assert.strictEqual(auditCreated, false);
    assert.deepStrictEqual(adminBroadcasts, []);
  });

  it('GET /api/admin/room-font returns persisted font for private room', async () => {
    ChatState.findOne = () => ({
      select: () => ({
        lean: async () => ({ chatFont: 'lora' }),
      }),
    });

    const res = await fetch(`${baseUrl}/api/admin/room-font`, {
      headers: {
        'x-admin-password': process.env.ADMIN_PASSWORD,
        'x-room-id': 'quietmeadow4821',
      },
    });
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.strictEqual(body.roomId, 'quietmeadow4821');
    assert.strictEqual(body.chatFont, 'lora');
    assert.ok(body.allowedFonts.includes('cursive'));
  });

  it('allows idle custom-font rooms to be pruned from RAM without leaking memory', () => {
    const idleRoomId = 'temp_idle_font_room_test';
    const state = getRoomState(idleRoomId);
    state.chatFont = 'cursive';
    state.chatFontLoaded = true;
    assert.strictEqual(roomStates.has(idleRoomId), true);

    pruneStaleState();
    assert.strictEqual(roomStates.has(idleRoomId), false);
  });
});
