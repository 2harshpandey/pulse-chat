// --- Rooms Router ---
const express = require('express');
const crypto = require('crypto');
const logger = require('../logger');
const Room = require('../models/room');
const Message = require('../models/message');
const MessageEvent = require('../models/messageEvent');
const AuditLog = require('../models/auditLog');
const { getRoomState, getCachedRoom, invalidateCachedRoom } = require('../state');
const { authLimiter, apiLimiter, adminLimiter, adminAuthWithAudit, extractIp, generateDeviceHash, checkPasswordRateLimit, checkAdminPasswordRateLimit, recordFailedPasswordAttempt, recordFailedAdminAttemptAcrossScope, resetPasswordAttempts, resetAdminAttemptsAcrossScope, isPasswordLocked } = require('../middleware');
const { timingSafeEqualStr, hashPasswordAsync, verifyPasswordAsync } = require('../security');

const router = express.Router();

let _broadcastToAdmins = () => {};
const setBroadcast = (fn) => { if (typeof fn === 'function') _broadcastToAdmins = fn; };

const escapeRegExp = (string) => string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Cache message counts per room to prevent N+1 full-collection aggregates under load
const _roomMessageCountCache = new Map(); // roomId -> { count: number, ts: number }
const ROOM_COUNT_CACHE_TTL_MS = 30 * 1000;

const getCachedMessageCounts = async (roomIds) => {
  if (!Array.isArray(roomIds) || roomIds.length === 0) return new Map();
  const now = Date.now();
  const countMap = new Map();
  const missingIds = [];

  for (const id of roomIds) {
    const cached = _roomMessageCountCache.get(id);
    if (cached && (now - cached.ts < ROOM_COUNT_CACHE_TTL_MS)) {
      countMap.set(id, cached.count);
    } else {
      missingIds.push(id);
    }
  }

  if (missingIds.length > 0) {
    const counts = await Message.aggregate([
      { $match: { roomId: { $in: missingIds } } },
      { $group: { _id: '$roomId', count: { $sum: 1 } } }
    ]);
    const foundIds = new Set();
    for (const c of counts) {
      countMap.set(c._id, c.count);
      _roomMessageCountCache.set(c._id, { count: c.count, ts: now });
      foundIds.add(c._id);
    }
    for (const id of missingIds) {
      if (!foundIds.has(id)) {
        countMap.set(id, 0);
        _roomMessageCountCache.set(id, { count: 0, ts: now });
      }
    }
  }

  return countMap;
};

if (typeof setInterval !== 'undefined') {
  setInterval(() => {
    const cutoff = Date.now() - ROOM_COUNT_CACHE_TTL_MS;
    for (const [k, v] of _roomMessageCountCache.entries()) {
      if (v.ts < cutoff) _roomMessageCountCache.delete(k);
    }
  }, 60 * 1000).unref();
}

// Create a new room
router.post('/', apiLimiter, async (req, res) => {
  const { name, isPrivate, joinPassword, description, adminPassword, fpData } = req.body || {};

  if (!name || !adminPassword || typeof name !== 'string' || typeof adminPassword !== 'string' || !name.trim() || !adminPassword.trim()) {
    return res.status(400).json({ error: 'Name and Admin Password are required.' });
  }

  if (adminPassword.trim().length < 6) {
    return res.status(400).json({ error: 'Admin Password must be at least 6 characters.' });
  }

  if (isPrivate && joinPassword !== undefined && joinPassword !== null && joinPassword !== '') {
    if (typeof joinPassword !== 'string' || joinPassword.trim().length < 6) {
      return res.status(400).json({ error: 'Join Password must be at least 6 characters if provided.' });
    }
  }

  if (name.length > 50) {
    return res.status(400).json({ error: 'Room name cannot exceed 50 characters.' });
  }

  if (description && (typeof description !== 'string' || description.length > 150)) {
    return res.status(400).json({ error: 'Room description cannot exceed 150 characters.' });
  }

  const clientIp = extractIp(req);
  const clientUa = req.headers['user-agent'] || '';
  const fingerprint = fpData ? generateDeviceHash({ ...fpData, userAgent: clientUa }) : 'unknown';

  try {
    // Check limit (3 rooms per IP/Fingerprint), skip for developer localhost in non-production
    const isLocalLoopback = clientIp === '127.0.0.1' || clientIp === '::1' || clientIp === '::ffff:127.0.0.1';
    const isDeveloper = process.env.NODE_ENV !== 'production' && isLocalLoopback;
    const ipCount = await Room.countDocuments({ creatorIp: clientIp });
    const fpCount = await Room.countDocuments({ creatorFingerprint: fingerprint });
    
    if (!isDeveloper && (ipCount >= 3 || (fingerprint !== 'unknown' && fpCount >= 3))) {
      return res.status(429).json({ error: 'You have reached the maximum limit of 3 chat rooms.' });
    }

    const customId = req.body?.customId;
    let alias = customId && typeof customId === 'string' ? customId.trim() : null;
    let id;
    
    if (alias) {
      if (!/^[a-zA-Z0-9._]{1,30}$/.test(alias) || alias === '.' || alias === '..') {
        return res.status(400).json({ error: 'Room ID must be 1-30 characters, containing only letters, numbers, periods, and underscores.' });
      }
      
      // Check if alias is taken (either as an id or alias)
      const safeAlias = escapeRegExp(alias);
      const existing = await Room.findOne({ $or: [{ id: new RegExp(`^${safeAlias}$`, 'i') }, { alias: new RegExp(`^${safeAlias}$`, 'i') }] });
      if (existing || alias.toLowerCase() === 'me' || alias.toLowerCase() === 'global') {
        return res.status(409).json({ error: 'Room ID is already taken.' });
      }
    }

    id = alias || crypto.randomBytes(24).toString('hex');

    const newRoom = new Room({
      id,
      alias: alias || undefined,
      name,
      description,
      isPrivate,
      joinPassword: (isPrivate && typeof joinPassword === 'string' && joinPassword.trim().length >= 6) ? await hashPasswordAsync(joinPassword.trim()) : undefined,
      adminPassword: await hashPasswordAsync(adminPassword),
      creatorIp: clientIp,
      creatorFingerprint: fingerprint
    });

    await newRoom.save();
    logger.info(`New ${newRoom.isPrivate ? 'private' : 'public'} room created: '${newRoom.name}' (${newRoom.id}).`);
    _broadcastToAdmins('me', 'activity', `New ${newRoom.isPrivate ? 'private' : 'public'} room created: '${newRoom.name}' (${newRoom.id}).`);

    res.status(201).json({
      success: true,
      room: {
        id: newRoom.id,
        name: newRoom.name,
        isPrivate: newRoom.isPrivate
      }
    });
  } catch (error) {
    logger.error('Failed to create room:', error);
    res.status(500).json({ error: 'Failed to create room.' });
  }
});

// Check if a room ID is available
router.get('/check-id', apiLimiter, async (req, res) => {
  const { id } = req.query;
  if (!id || typeof id !== 'string') return res.status(400).json({ error: 'ID is required.' });
  const cleanId = id.trim();
  if (!/^[a-zA-Z0-9._]{1,30}$/.test(cleanId) || cleanId === '.' || cleanId === '..') {
    return res.json({ available: false });
  }
  if (cleanId.toLowerCase() === 'me' || cleanId.toLowerCase() === 'global') {
    return res.json({ available: false });
  }
  try {
    const safeId = escapeRegExp(cleanId);
    const existing = await Room.findOne({ $or: [{ id: new RegExp(`^${safeId}$`, 'i') }, { alias: new RegExp(`^${safeId}$`, 'i') }] });
    res.json({ available: !existing });
  } catch (err) {
    res.status(500).json({ error: 'Failed to check ID.' });
  }
});

// Get room metadata (isPrivate, requiresPassword)
router.get('/:id/meta', apiLimiter, async (req, res) => {
  const { id } = req.params;
  try {
    const cleanId = String(id || '').trim();
    if (cleanId.toLowerCase() === 'global') {
      return res.json({ id: 'global', isPrivate: false, requiresPassword: false, name: 'Global Chat' });
    }
    if (cleanId.toLowerCase() === 'me') {
      return res.json({
        id: 'me',
        isPrivate: true,
        requiresPassword: true,
        name: 'Private Room',
        description: 'Direct private chat room'
      });
    }
    const room = await Room.findByIdOrAlias(cleanId);
    if (!room) return res.status(404).json({ error: 'Room not found.' });
    res.json({
      id: room.id,
      isPrivate: room.isPrivate,
      requiresPassword: room.isPrivate && !!room.joinPassword,
      name: room.name,
      description: room.description
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch room meta.' });
  }
});

const verifyRoomJoinCredentials = async ({ req, cleanRoomId, password }) => {
  const lowerRoomId = cleanRoomId.toLowerCase();

  const logFailedJoinAttempt = (targetRoomId) => {
    recordFailedPasswordAttempt(req.passwordRateLimitKey, req);
    const ip = extractIp(req);
    const userAgent = req.headers['user-agent'] || '';
    const username = req.body?.username;
    AuditLog.create({
      roomId: targetRoomId,
      type: 'join_failed_password',
      details: { username, reason: 'Incorrect room password' },
      ip,
      userAgent,
    }).then((entry) => {
      _broadcastToAdmins(targetRoomId, 'audit_log', entry);
      _broadcastToAdmins(targetRoomId, 'activity', `Join attempt failed: Incorrect password on room '${targetRoomId}'.`);
    }).catch(() => {});
  };

  if (lowerRoomId === 'global') {
    return { status: 200, roomId: 'global' };
  }

  if (lowerRoomId === 'me') {
    const clientPw = process.env.CLIENT_PASSWORD;
    if (!clientPw) {
      logger.error('Security misconfiguration: CLIENT_PASSWORD is not set; rejecting /me room join.');
      return { status: 503, error: 'Room authentication is currently unavailable.' };
    }
    if (typeof password !== 'string' || !timingSafeEqualStr(password, clientPw)) {
      logFailedJoinAttempt('me');
      return { status: 401, error: 'Incorrect password.' };
    }
    resetPasswordAttempts(req.passwordRateLimitKey);
    return { status: 200, roomId: 'me' };
  }

  const room = await Room.findByIdOrAlias(cleanRoomId);
  if (!room) {
    return { status: 404, error: 'Chat room does not exist.' };
  }

  if (room.isPrivate && room.joinPassword) {
    const valid = Boolean(typeof password === 'string' && password && await verifyPasswordAsync(password, room.joinPassword));
    if (!valid) {
      logFailedJoinAttempt(room.id);
      return { status: 401, error: 'Incorrect password.' };
    }
    if (!room.joinPassword.startsWith('scrypt$')) {
      room.joinPassword = await hashPasswordAsync(password);
      room.save().catch((err) => logger.error('Failed to upgrade legacy room password:', err));
      invalidateCachedRoom(room.id);
      if (room.alias) invalidateCachedRoom(room.alias);
    }
  }

  resetPasswordAttempts(req.passwordRateLimitKey);
  return { status: 200, roomId: room.id };
};

// Verify room join credentials before connecting
router.post('/verify-join', authLimiter, checkPasswordRateLimit, async (req, res) => {
  const { roomId, password } = req.body || {};
  if (!roomId || typeof roomId !== 'string' || !roomId.trim()) {
    return res.status(400).json({ error: 'Room ID must be a non-empty string.' });
  }
  try {
    const result = await verifyRoomJoinCredentials({ req, cleanRoomId: roomId.trim(), password });
    if (result.status !== 200) {
      return res.status(result.status).json({ error: result.error });
    }
    return res.json({ valid: true, roomId: result.roomId });
  } catch (err) {
    logger.error('Error in verify-join:', err);
    return res.status(500).json({ error: 'Internal server error.' });
  }
});

const formatPublicRoomSummary = (room, countMap) => {
  const canonicalId = room.id;
  const activeId = room.alias || room.id;
  const state = getRoomState(canonicalId);
  return {
    id: activeId,
    canonicalId,
    alias: room.alias || undefined,
    name: room.name,
    description: room.description,
    isPrivate: room.isPrivate,
    onlineCount: state.onlineUsers.size,
    totalMessages: countMap.get(canonicalId) || 0,
  };
};

// Get public rooms
router.get('/', apiLimiter, async (req, res) => {
  try {
    const rawPage = parseInt(req.query.page, 10);
    const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.min(rawPage, 1000) : 1;
    const limit = 9;
    const skip = (page - 1) * limit;

    const [publicRooms, totalCount] = await Promise.all([
      Room.find({ isPrivate: false }).sort({ createdAt: -1 }).skip(skip).limit(limit),
      Room.countDocuments({ isPrivate: false })
    ]);
    const hasMore = skip + publicRooms.length < totalCount;
    const roomIds = publicRooms.map(r => r.id);
    const countMap = await getCachedMessageCounts(roomIds);

    const roomsWithStats = publicRooms.map((room) => formatPublicRoomSummary(room, countMap));

    res.json({ rooms: roomsWithStats, hasMore });
  } catch (error) {
    logger.error('Failed to fetch rooms:', error);
    res.status(500).json({ error: 'Failed to fetch rooms.' });
  }
});

// Search public rooms
router.get('/search', apiLimiter, async (req, res) => {
  const { q } = req.query;
  if (!q || typeof q !== 'string') {
    return res.status(400).json({ error: 'Search query is required.' });
  }
  if (q.length > 100) {
    return res.status(400).json({ error: 'Search query is too long.' });
  }

  try {
    const rawPage = parseInt(req.query.page, 10);
    const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.min(rawPage, 1000) : 1;
    const limit = 9;
    const skip = (page - 1) * limit;

    const safeQ = escapeRegExp(q);
    const query = {
      isPrivate: false,
      $or: [
        { alias: new RegExp(`^${safeQ}`, 'i') },
        { id: new RegExp(`^${safeQ}`, 'i') },
        { name: new RegExp(safeQ, 'i') }
      ]
    };

    const [rooms, totalCount] = await Promise.all([
      Room.find(query).sort({ createdAt: -1 }).skip(skip).limit(limit),
      Room.countDocuments(query)
    ]);
    const hasMore = skip + rooms.length < totalCount;

    const roomIds = rooms.map(r => r.id);
    const countMap = await getCachedMessageCounts(roomIds);

    const roomsWithStats = rooms.map((room) => formatPublicRoomSummary(room, countMap));

    res.json({ rooms: roomsWithStats, hasMore });
  } catch (error) {
    logger.error('Failed to search rooms:', error);
    res.status(500).json({ error: 'Failed to search rooms.' });
  }
});

// Verify password
router.post('/join', authLimiter, checkPasswordRateLimit, async (req, res) => {
  const { id, joinPassword } = req.body || {};
  if (!id || typeof id !== 'string' || !id.trim()) {
    return res.status(400).json({ error: 'Room ID is required.' });
  }
  try {
    const result = await verifyRoomJoinCredentials({ req, cleanRoomId: String(id).trim(), password: joinPassword });
    if (result.status !== 200) {
      return res.status(result.status).json({ error: result.status === 404 ? 'Room not found.' : result.status === 401 ? 'Invalid password.' : result.error });
    }
    return res.json({ success: true, roomId: result.roomId });
  } catch (error) {
    logger.error('Failed to verify join:', error);
    res.status(500).json({ error: 'Failed to join room.' });
  }
});

// Verify admin access
router.post('/admin-auth', authLimiter, checkAdminPasswordRateLimit, async (req, res) => {
  const { roomId, adminPassword } = req.body || {};
  
  if (!roomId || typeof roomId !== 'string' || !roomId.trim() || !adminPassword || typeof adminPassword !== 'string') {
    return res.status(400).json({ error: 'Room ID and Admin Password must be non-empty strings.' });
  }
  const cleanRoomId = roomId.trim();
  const lowerRoomId = cleanRoomId.toLowerCase();
  const clientIp = extractIp(req);

  try {
    if ((lowerRoomId === 'me' || lowerRoomId === 'global') && process.env.ADMIN_PASSWORD && timingSafeEqualStr(adminPassword, process.env.ADMIN_PASSWORD)) {
       resetAdminAttemptsAcrossScope(req.passwordRateLimitKey, clientIp);
       logger.info(`Super Admin authenticated via HTTP for room '${lowerRoomId}'.`);
       return res.json({ success: true, roomId: lowerRoomId });
    }

    const room = await Room.findByIdOrAlias(cleanRoomId);
    if (!room) {
      if (lowerRoomId === 'me' || lowerRoomId === 'global') {
        recordFailedAdminAttemptAcrossScope(req.passwordRateLimitKey, clientIp, req);
        const userAgent = req.headers['user-agent'] || '';
        AuditLog.create({
          roomId: lowerRoomId,
          type: 'admin_auth_failed',
          details: { reason: 'Incorrect admin password' },
          ip: clientIp,
          userAgent,
        }).then((entry) => {
          _broadcastToAdmins(lowerRoomId, 'audit_log', entry);
          _broadcastToAdmins(lowerRoomId, 'activity', `Security warning: Failed admin login attempt for room '${lowerRoomId}'.`);
        }).catch(() => {});
        return res.status(401).json({ error: 'Invalid admin password.' });
      }
      return res.status(404).json({ error: 'Room not found.' });
    }

    const matchesRoomPassword = await verifyPasswordAsync(adminPassword, room.adminPassword);
    const matchesSuperPassword = Boolean(process.env.ADMIN_PASSWORD && timingSafeEqualStr(adminPassword, process.env.ADMIN_PASSWORD));
    if (matchesRoomPassword || matchesSuperPassword) {
      resetAdminAttemptsAcrossScope(req.passwordRateLimitKey, clientIp);
      if (room.adminPassword && !room.adminPassword.startsWith('scrypt$') && matchesRoomPassword) {
        room.adminPassword = await hashPasswordAsync(adminPassword);
        room.save().catch((err) => logger.error('Failed to upgrade legacy admin password:', err));
        invalidateCachedRoom(room.id);
      }
      logger.info(`${matchesSuperPassword ? 'Super Admin' : 'Admin'} authenticated via HTTP for room '${room.id}'.`);
      return res.json({ success: true, roomId: room.id });
    }

    recordFailedAdminAttemptAcrossScope(req.passwordRateLimitKey, clientIp, req);
    const userAgent = req.headers['user-agent'] || '';
    AuditLog.create({
      roomId: room.id,
      type: 'admin_auth_failed',
      details: { reason: 'Incorrect admin password' },
      ip: clientIp,
      userAgent,
    }).then((entry) => {
      _broadcastToAdmins(room.id, 'audit_log', entry);
      _broadcastToAdmins(room.id, 'activity', `Security warning: Failed admin login attempt for room '${room.id}'.`);
    }).catch(() => {});
    return res.status(401).json({ error: 'Invalid admin password.' });
  } catch (error) {
    logger.error('Failed to verify admin access:', error);
    res.status(500).json({ error: 'Failed to verify admin access.' });
  }
});

const loadCustomRoomForMutation = async (req, res) => {
  if (req.roomId === 'me' || req.roomId === 'global') {
    res.status(403).json({ error: 'Cannot modify default system room settings.' });
    return null;
  }
  const room = await Room.findByIdOrAlias(req.roomId);
  if (!room) {
    res.status(404).json({ error: 'Room not found.' });
    return null;
  }
  return room;
};

// Admin room details
router.get('/admin/details', adminLimiter, adminAuthWithAudit, async (req, res) => {
  try {
    const canonicalId = req.roomId;
    const isDefaultRoom = canonicalId === 'me' || canonicalId === 'global';
    const room = isDefaultRoom ? null : await getCachedRoom(canonicalId);
    res.json({
      id: canonicalId,
      name: room ? room.name : (canonicalId === 'global' ? 'Global Chat' : 'Main Room'),
      description: room?.description,
      alias: room?.alias,
      lastIdChangeAt: room?.lastIdChangeAt,
      isPrivate: room?.isPrivate,
      hasJoinPassword: !!room?.joinPassword,
    });
  } catch (error) {
    res.status(500).json({ error: 'Failed to get room details' });
  }
});

router.put('/admin/details', adminLimiter, adminAuthWithAudit, async (req, res) => {
  const { name, description } = req.body || {};

  if (name !== undefined) {
    if (typeof name !== 'string' || !name.trim() || name.length > 50) {
      return res.status(400).json({ error: 'Room name must be a string between 1 and 50 characters.' });
    }
  }
  if (description !== undefined && description !== null) {
    if (typeof description !== 'string' || description.length > 150) {
      return res.status(400).json({ error: 'Room description cannot exceed 150 characters.' });
    }
  }

  try {
    const room = await loadCustomRoomForMutation(req, res);
    if (!room) return;

    if (name) room.name = name;
    if (description !== undefined) room.description = description;

    await room.save();
    invalidateCachedRoom(room.id);
    if (room.alias) invalidateCachedRoom(room.alias);
    logger.info(`Room details updated for room '${room.id}' by ${req.isSuperAdmin ? 'Super Admin' : 'Admin'}.`);
    _broadcastToAdmins(room.id, 'activity', 'Admin updated room details (name/description).');
    res.json({ success: true, name: room.name, description: room.description });
  } catch (error) {
    logger.error('Failed to update room details:', error);
    res.status(500).json({ error: 'Failed to update room details.' });
  }
});

router.put('/admin/roomId', adminLimiter, adminAuthWithAudit, async (req, res) => {
  const { newRoomId } = req.body || {};
  if (typeof newRoomId !== 'string' || !newRoomId.trim()) {
    return res.status(400).json({ error: 'New Room ID is required.' });
  }

  try {
    const room = await loadCustomRoomForMutation(req, res);
    if (!room) return;

    // Validate newRoomId
    const alias = newRoomId.trim();
    if (!/^[a-zA-Z0-9._]{1,30}$/.test(alias) || alias === '.' || alias === '..') {
      return res.status(400).json({ error: 'Room ID must be 1-30 characters, containing only letters, numbers, periods, and underscores.' });
    }

    if (room.alias === alias || (!room.alias && room.id === alias)) {
      return res.json({ success: true }); // No change
    }

    // Enforce 14-day limit
    if (room.lastIdChangeAt) {
      const daysSinceChange = (Date.now() - new Date(room.lastIdChangeAt).getTime()) / (1000 * 60 * 60 * 24);
      if (daysSinceChange < 14) {
        return res.status(403).json({ error: `Room ID can only be changed once every 14 days. Try again in ${Math.ceil(14 - daysSinceChange)} days.` });
      }
    }

    // Check availability
    const safeAlias = escapeRegExp(alias);
    const existing = await Room.findOne({ $or: [{ id: new RegExp(`^${safeAlias}$`, 'i') }, { alias: new RegExp(`^${safeAlias}$`, 'i') }] });
    if ((existing && !existing._id.equals(room._id)) || alias.toLowerCase() === 'me' || alias.toLowerCase() === 'global') {
      return res.status(409).json({ error: 'Room ID is already taken.' });
    }

    const previousAlias = room.alias;
    room.alias = alias;
    room.lastIdChangeAt = new Date();
    await room.save();
    invalidateCachedRoom(room.id);
    if (previousAlias) invalidateCachedRoom(previousAlias);
    if (alias) invalidateCachedRoom(alias);

    // Migrate messages and events associated with the previous alias to canonical room.id
    if (previousAlias && previousAlias !== room.id) {
      await Promise.all([
        Message.updateMany({ roomId: previousAlias }, { $set: { roomId: room.id } }),
        MessageEvent.updateMany({ roomId: previousAlias }, { $set: { roomId: room.id } }),
      ]).catch((err) => logger.error('Failed to migrate records to canonical roomId on alias change:', err));
    }

    logger.info(`Room URL alias changed for room '${room.id}' from '${previousAlias || room.id}' to '${alias}' by ${req.isSuperAdmin ? 'Super Admin' : 'Admin'}.`);
    _broadcastToAdmins(room.id, 'activity', `Admin changed room URL ID from '${previousAlias || room.id}' to '${alias}'.`);
    res.json({ success: true, newAlias: alias, canonicalId: room.id, lastIdChangeAt: room.lastIdChangeAt });
  } catch (error) {
    logger.error('Failed to update room ID:', error);
    res.status(500).json({ error: 'Failed to update room ID.' });
  }
});

router.put('/admin/joinPassword', adminLimiter, adminAuthWithAudit, async (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  const joinPwLockKey = `${req.passwordRateLimitKey}_joinpw`;
  const remaining = isPasswordLocked(joinPwLockKey);
  if (remaining > 0) {
    return res.status(429).json({ error: `Too many failed attempts. Locked out for ${remaining} seconds.` });
  }

  try {
    const room = await loadCustomRoomForMutation(req, res);
    if (!room) return;

    if (room.joinPassword) {
      if (
        typeof currentPassword !== 'string' ||
        !currentPassword ||
        !await verifyPasswordAsync(currentPassword, room.joinPassword)
      ) {
        recordFailedPasswordAttempt(joinPwLockKey, req);
        return res.status(400).json({ error: 'Current password is not correct.' });
      }
    } else if (typeof currentPassword === 'string' && currentPassword.trim().length > 0) {
      return res.status(400).json({
        error: 'This room is currently public and has no join password. Leave current password empty to set one.',
      });
    }

    resetPasswordAttempts(joinPwLockKey);

    if (!newPassword || typeof newPassword !== 'string' || newPassword.trim().length < 6) {
      return res.status(400).json({ error: 'New password must be a string of at least 6 characters.' });
    }
    const cleanNewPassword = newPassword.trim();

    if (room.joinPassword && await verifyPasswordAsync(cleanNewPassword, room.joinPassword)) {
      return res.status(400).json({ error: 'New password cannot be the same as the current password.' });
    }

    const hadJoinPassword = Boolean(room.joinPassword);
    room.joinPassword = await hashPasswordAsync(cleanNewPassword);
    room.isPrivate = true; // Implicitly private if it has a join password

    await room.save();
    invalidateCachedRoom(room.id);
    if (room.alias) invalidateCachedRoom(room.alias);

    const pwAction = hadJoinPassword ? 'changed' : 'set';
    logger.info(`Join password ${pwAction} for room '${room.id}' by ${req.isSuperAdmin ? 'Super Admin' : 'Admin'}.`);
    _broadcastToAdmins(
      room.id,
      'activity',
      hadJoinPassword
        ? 'Admin changed the room join password.'
        : 'Admin set a join password. Room is now private.'
    );
    try {
      const entry = await AuditLog.create({
        roomId: room.id,
        type: 'join_password_updated',
        details: { action: pwAction },
        ip: extractIp(req),
        userAgent: req.headers['user-agent'] || '',
      });
      _broadcastToAdmins(room.id, 'audit_log', entry);
    } catch (auditErr) {
      logger.warn('Failed to write join_password_updated audit log:', auditErr?.message);
    }

    res.json({ success: true });
  } catch (error) {
    logger.error('Failed to update join password:', error);
    res.status(500).json({ error: 'Failed to update join password.' });
  }
});

router.delete('/admin/joinPassword', adminLimiter, adminAuthWithAudit, async (req, res) => {
  try {
    const room = await loadCustomRoomForMutation(req, res);
    if (!room) return;

    const hadPassword = Boolean(room.joinPassword || room.isPrivate);
    room.joinPassword = undefined;
    room.isPrivate = false; // Make the room public again

    await room.save();
    invalidateCachedRoom(room.id);
    if (room.alias) invalidateCachedRoom(room.alias);

    if (hadPassword) {
      logger.info(`Join password removed for room '${room.id}' by ${req.isSuperAdmin ? 'Super Admin' : 'Admin'} (room is now public).`);
      _broadcastToAdmins(room.id, 'activity', 'Admin removed the join password. Room is now public.');
      try {
        const entry = await AuditLog.create({
          roomId: room.id,
          type: 'join_password_removed',
          details: {},
          ip: extractIp(req),
          userAgent: req.headers['user-agent'] || '',
        });
        _broadcastToAdmins(room.id, 'audit_log', entry);
      } catch (auditErr) {
        logger.warn('Failed to write join_password_removed audit log:', auditErr?.message);
      }
    }

    res.json({ success: true });
  } catch (error) {
    logger.error('Failed to remove join password:', error);
    res.status(500).json({ error: 'Failed to remove join password.' });
  }
});

router.setBroadcast = setBroadcast;
module.exports = router;
