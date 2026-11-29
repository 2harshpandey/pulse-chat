const { describe, it } = require('node:test');
const assert = require('node:assert');
const { getRoomState, deleteRoomState } = require('../state');
const {
  handleSocketClose,
  handleUserLogout,
  handleStartTyping,
  handleStopTyping,
  handleFilePickerOpen,
  handleFilePickerClose,
} = require('../websocket/presenceHandler');
const { handleReportUser } = require('../websocket/reportHandler');
const { generateSessionToken, hashSessionToken } = require('../security');
const User = require('../models/user');
const UserReport = require('../models/userReport');

describe('WebSocket Presence & Disconnect Grace Handling', () => {
  it('expires heartbeat-terminated dead sockets rapidly (1.5s) instead of holding 10s+ in onlineUsers', async () => {
    const roomId = 'test-room-heartbeat-close';
    const roomState = getRoomState(roomId);
    roomState.onlineUsers.clear();
    roomState.pendingDisconnects.clear();
    roomState.filePickerPresenceGrace.clear();

    roomState.onlineUsers.set('user-ghost', { userId: 'user-ghost', username: 'GhostUser' });

    const ws = {
      userId: 'user-ghost',
      roomId,
      terminatedByHeartbeat: true,
      readyState: 3, // CLOSED
    };
    const wss = { clients: new Set() };

    const broadcastedSystems = [];
    const broadcastedOnlineLists = [];

    handleSocketClose({
      ws,
      wss,
      broadcastToAdmins: () => {},
      _broadcast: (_rId, payload) => broadcastedSystems.push(payload),
      _broadcastOnlineUsers: (rId) => broadcastedOnlineLists.push(Array.from(getRoomState(rId).onlineUsers.keys())),
    });

    assert.ok(roomState.pendingDisconnects.has('user-ghost'));

    // Should still be pending briefly at 200ms, then gone before 2000ms (1500ms timer)
    await new Promise((r) => setTimeout(r, 1700));

    assert.strictEqual(roomState.onlineUsers.has('user-ghost'), false);
    assert.strictEqual(roomState.pendingDisconnects.has('user-ghost'), false);
    assert.ok(broadcastedSystems.some((m) => m.text === 'GhostUser has left the chat.'));

    deleteRoomState(roomId);
  });

  it('ignores dead other sockets (isAlive=false or terminatedByHeartbeat=true) when checking hasOtherActiveSocket', () => {
    const roomId = 'test-room-other-socket';
    const roomState = getRoomState(roomId);
    roomState.onlineUsers.clear();
    roomState.pendingDisconnects.clear();

    roomState.onlineUsers.set('user-1', { userId: 'user-1', username: 'UserOne' });

    const closingWs = { userId: 'user-1', roomId, readyState: 3 };
    const deadZombieWs = { userId: 'user-1', roomId, readyState: 1, isAlive: false, terminatedByHeartbeat: true };
    const wss = { clients: new Set([deadZombieWs]) };

    handleSocketClose({
      ws: closingWs,
      wss,
      broadcastToAdmins: () => {},
      _broadcast: () => {},
      _broadcastOnlineUsers: () => {},
    });

    // Dead zombie socket must NOT block scheduling disconnect cleanup
    assert.ok(roomState.pendingDisconnects.has('user-1'));
    const timer = roomState.pendingDisconnects.get('user-1');
    clearTimeout(timer);
    deleteRoomState(roomId);
  });

  it('rejects typing, file-picker grace, and user reports when session token is invalid or revoked after logout', async () => {
    const roomId = 'test-room-session-enforcement';
    const roomState = getRoomState(roomId);
    const userId = 'user-session-1';
    const token = generateSessionToken(userId, roomId);
    roomState.loggedInUsers.set(userId, {
      userId,
      username: 'Alice',
      sessionToken: token,
      sessionTokenHash: hashSessionToken(token),
      sessionTokens: new Set([token]),
    });
    roomState.onlineUsers.set(userId, { userId, username: 'Alice' });

    const origUserUpdateOne = User.updateOne;
    const origUserFindOne = User.findOne;
    const origReportCreate = UserReport.create;
    User.updateOne = async () => ({});
    User.findOne = () => ({ lean: async () => null });
    let reportCreated = false;
    UserReport.create = async () => {
      reportCreated = true;
      return { toObject: () => ({ _id: 'rep-1' }) };
    };

    try {
      const sent = [];
      let closed = false;
      let terminated = false;
      const ws = {
        userId,
        username: 'Alice',
        roomId,
        sessionToken: token,
        readyState: 1,
        send: (payload) => sent.push(JSON.parse(payload)),
        close: () => { closed = true; },
        terminate: () => { terminated = true; },
      };

      // Valid session can start/stop typing and open/close file picker
      await handleStartTyping({ ws, parsedMessage: { activity: 'typing' }, _broadcastOnlineUsers: () => {} });
      assert.strictEqual(roomState.typingUsers.get(userId), 'typing');
      await handleStopTyping({ ws, _broadcastOnlineUsers: () => {} });
      assert.strictEqual(roomState.typingUsers.has(userId), false);

      await handleFilePickerOpen({ ws, parsedMessage: { ttlMs: 30000 } });
      assert.strictEqual(roomState.filePickerPresenceGrace.has(userId), true);
      await handleFilePickerClose({ ws });
      assert.strictEqual(roomState.filePickerPresenceGrace.has(userId), false);

      // Logout clears socket identity and revokes session
      await handleUserLogout({
        ws,
        parsedMessage: { userId },
        wss: { clients: new Set([ws]) },
        broadcastToAdmins: () => {},
        _broadcast: () => {},
        _broadcastOnlineUsers: () => {},
      });

      assert.strictEqual(ws.userId, null);
      assert.strictEqual(ws.roomId, null);
      assert.strictEqual(ws.sessionToken, null);
      await new Promise((r) => setTimeout(r, 80));
      assert.strictEqual(closed, true);

      // Even if a forged socket retains userId/roomId with a stale/revoked token, handlers must reject it
      const staleWs = {
        userId,
        username: 'Alice',
        roomId,
        sessionToken: token,
        readyState: 1,
        send: (payload) => sent.push(JSON.parse(payload)),
        terminate: () => { terminated = true; },
      };

      await handleStartTyping({ ws: staleWs, parsedMessage: { activity: 'typing' }, _broadcastOnlineUsers: () => {} });
      await handleFilePickerOpen({ ws: staleWs, parsedMessage: { ttlMs: 30000 } });
      await handleReportUser({
        ws: staleWs,
        parsedMessage: { reportedUserId: 'victim-1', reason: 'Spamming chat messages' },
        broadcastToAdmins: () => {},
      });

      assert.strictEqual(roomState.typingUsers.has(userId), false);
      assert.strictEqual(roomState.filePickerPresenceGrace.has(userId), false);
      assert.strictEqual(reportCreated, false);
      assert.strictEqual(terminated, true);
      assert.ok(sent.some((m) => m.type === 'force_logout'));

      // Concurrent double user_logout must only emit one leave notification
      const user2 = 'user-session-2';
      const token2 = generateSessionToken(user2, roomId);
      roomState.loggedInUsers.set(user2, {
        userId: user2,
        username: 'Bob',
        sessionToken: token2,
        sessionTokenHash: hashSessionToken(token2),
        sessionTokens: new Set([token2]),
      });
      roomState.onlineUsers.set(user2, { userId: user2, username: 'Bob' });
      const leaveBroadcasts = [];
      const ws2 = {
        userId: user2,
        username: 'Bob',
        roomId,
        sessionToken: token2,
        readyState: 1,
        send: () => {},
        close: () => {},
      };
      await Promise.all([
        handleUserLogout({
          ws: ws2,
          parsedMessage: { userId: user2 },
          wss: { clients: new Set([ws2]) },
          broadcastToAdmins: () => {},
          _broadcast: (_rId, payload) => leaveBroadcasts.push(payload),
          _broadcastOnlineUsers: () => {},
        }),
        handleUserLogout({
          ws: ws2,
          parsedMessage: { userId: user2 },
          wss: { clients: new Set([ws2]) },
          broadcastToAdmins: () => {},
          _broadcast: (_rId, payload) => leaveBroadcasts.push(payload),
          _broadcastOnlineUsers: () => {},
        }),
      ]);
      assert.strictEqual(leaveBroadcasts.length, 1);
      assert.strictEqual(leaveBroadcasts[0].text, 'Bob has left the chat.');
    } finally {
      User.updateOne = origUserUpdateOne;
      User.findOne = origUserFindOne;
      UserReport.create = origReportCreate;
      deleteRoomState(roomId);
    }
  });
});
