const express = require('express');
const logger = require('../../logger');
const Room = require('../../models/room');
const Message = require('../../models/message');
const MessageEvent = require('../../models/messageEvent');
const AuditLog = require('../../models/auditLog');
const LoginLockdown = require('../../models/loginLockdown');
const BlockedUser = require('../../models/blockedUser');
const UserReport = require('../../models/userReport');
const ChatState = require('../../models/chatState');
const User = require('../../models/user');
const TempLink = require('../../models/tempLink');
const { batchDeleteCloudinaryAssets, extractMediaRecordsFromEvents } = require('../../security');
const { deleteRoomState, getRoomState } = require('../../state');
const { adminLimiter, adminAuth, extractIp } = require('../../middleware');
const {
  ALLOWED_CHAT_FONTS,
  validateChatFontId,
  sanitizeChatFontId,
  validateChatFontBoolean,
  sanitizeChatFontBoolean,
} = require('../../fonts');

const cleanupRoomMediaAssets = async (roomIdentifiers) => {
  try {
    const [messagesWithMedia, eventsWithMedia] = await Promise.all([
      Message.find({
        roomId: { $in: roomIdentifiers },
        url: { $exists: true, $ne: null }
      }).select('id url type').lean(),
      MessageEvent.find({
        roomId: { $in: roomIdentifiers },
        $or: [
          { 'message.url': { $exists: true, $ne: null } },
          { 'deletedContent.url': { $exists: true, $ne: null } },
          { 'file.url': { $exists: true, $ne: null } },
        ],
      }).select('messageId message.id message.url message.type deletedContent file').lean(),
    ]);

    const mediaToPurge = [
      ...(messagesWithMedia || []),
      ...extractMediaRecordsFromEvents(eventsWithMedia),
    ];

    if (mediaToPurge.length > 0) {
      batchDeleteCloudinaryAssets(mediaToPurge).catch((err) => {
        logger.warn('Failed to clean up Cloudinary assets during room deletion:', err?.message);
      });
    }
  } catch (err) {
    logger.error('Error during room media asset cleanup:', err);
  }
};

module.exports = (wss, broadcasts) => {
  const { broadcastToAdmins } = broadcasts;
  const router = express.Router();

  // --- Global Super Admin Room Management ---
  router.get('/api/admin/rooms', adminLimiter, adminAuth, async (req, res) => {
    try {
      if (!req.isSuperAdmin || (req.roomId !== 'me' && req.roomId !== 'global')) {
        return res.status(403).json({ error: 'Forbidden: Super Admin only' });
      }

      const rooms = await Room.find({}).sort({ createdAt: -1 }).limit(1000).lean();

      // Strip passwords before sending to frontend
      const safeRooms = rooms.map((r) => {
        const { joinPassword, adminPassword, ...safeRoom } = r;
        safeRoom.hasJoinPassword = !!joinPassword;
        safeRoom.hasAdminPassword = !!adminPassword;
        return safeRoom;
      });

      res.json(safeRooms);
    } catch (error) {
      logger.error('Error fetching all rooms for super admin:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  const purgeRoomAndNotifyClients = async (roomIdentifiers, deleteRoomQuery) => {
    // Clean up Cloudinary assets before purging messages from DB
    await cleanupRoomMediaAssets(roomIdentifiers);

    await Promise.all([
      Room.deleteOne(deleteRoomQuery),
      Message.deleteMany({ roomId: { $in: roomIdentifiers } }),
      MessageEvent.deleteMany({ roomId: { $in: roomIdentifiers } }),
      AuditLog.deleteMany({ roomId: { $in: roomIdentifiers } }),
      LoginLockdown.deleteMany({ roomId: { $in: roomIdentifiers } }),
      BlockedUser.deleteMany({ roomId: { $in: roomIdentifiers } }),
      UserReport.deleteMany({ roomId: { $in: roomIdentifiers } }),
      ChatState.deleteMany({ roomId: { $in: roomIdentifiers } }),
      User.deleteMany({ roomId: { $in: roomIdentifiers } }),
      TempLink.deleteMany({ roomId: { $in: roomIdentifiers } }),
    ]);

    wss.clients.forEach((client) => {
      if (roomIdentifiers.includes(client.roomId) && client.readyState === 1) {
        if (client.isAdmin) {
          try {
            client.close(1008, 'Room deleted by administrator');
          } catch (e) {}
        } else {
          client.send(JSON.stringify({ type: 'force_logout', message: 'Room has been deleted by an administrator.' }));
          setTimeout(() => client.terminate(), 500);
        }
      }
    });

    roomIdentifiers.forEach(id => deleteRoomState(id));
  };

  router.delete('/api/admin/rooms/:id', adminLimiter, adminAuth, async (req, res) => {
    try {
      if (!req.isSuperAdmin || (req.roomId !== 'me' && req.roomId !== 'global')) {
        return res.status(403).json({ error: 'Forbidden: Super Admin only' });
      }

      const targetRoomParam = req.params.id;
      if (targetRoomParam === 'me' || targetRoomParam === 'global') {
        return res.status(403).json({ error: 'Cannot delete the system default rooms.' });
      }

      const room = await Room.findByIdOrAlias(targetRoomParam);

      if (!room) {
        return res.status(404).json({ error: 'Room not found' });
      }

      if (room.id === 'me' || room.id === 'global') {
        return res.status(403).json({ error: 'Cannot delete the system default rooms.' });
      }

      const roomIdentifiers = Array.from(new Set([room.id, room.alias, targetRoomParam].filter(Boolean)));
      await purgeRoomAndNotifyClients(roomIdentifiers, { id: room.id });

      const auditEntry = await AuditLog.create({
        roomId: 'me',
        type: 'room_deleted',
        details: { targetRoomId: room.id, message: `Super Admin deleted room: ${room.id} (${room.name || 'Room'})` },
        ip: extractIp(req),
        userAgent: req.headers['user-agent'] || '',
        timestamp: new Date(),
      });
      logger.info(`Super Admin deleted room '${room.id}' (${room.name || 'Room'}).`);
      if (typeof broadcastToAdmins === 'function') {
        broadcastToAdmins('me', 'audit_log', auditEntry);
        broadcastToAdmins('me', 'activity', `Super Admin deleted room '${room.id}' (${room.name || 'Room'}).`);
      }

      res.json({ success: true, message: 'Room deleted successfully' });
    } catch (error) {
      logger.error('Error deleting room by super admin:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  // --- Per-Room Chat Font (available for /me via /admin/me or super admin, /global, and all custom rooms) ---
  router.get('/api/admin/room-font', adminLimiter, adminAuth, async (req, res) => {
    try {
      const roomId = req.roomId;
      const doc = await ChatState.findOne({ roomId }).select('chatFont chatFontBold chatFontItalic').lean();
      const roomState = getRoomState(roomId);
      const chatFont = sanitizeChatFontId(doc?.chatFont ?? roomState.chatFont);
      const chatFontBold = sanitizeChatFontBoolean(doc?.chatFontBold ?? roomState.chatFontBold);
      const chatFontItalic = sanitizeChatFontBoolean(doc?.chatFontItalic ?? roomState.chatFontItalic);
      roomState.chatFont = chatFont;
      roomState.chatFontBold = chatFontBold;
      roomState.chatFontItalic = chatFontItalic;
      roomState.chatFontLoaded = true;
      res.json({
        roomId,
        chatFont,
        chatFontBold,
        chatFontItalic,
        allowedFonts: ALLOWED_CHAT_FONTS,
      });
    } catch (error) {
      logger.error('Failed to fetch room chat font:', error);
      res.status(500).json({ error: 'Failed to load room font setting.' });
    }
  });

  router.put('/api/admin/room-font', adminLimiter, adminAuth, async (req, res) => {
    try {
      const roomId = req.roomId;
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const validFont = validateChatFontId(body.chatFont);
      if (!validFont) {
        return res.status(400).json({ error: 'Invalid font selection.' });
      }

      const roomState = getRoomState(roomId);
      let nextBold = sanitizeChatFontBoolean(roomState.chatFontBold);
      let nextItalic = sanitizeChatFontBoolean(roomState.chatFontItalic);

      if (body.chatFontBold !== undefined) {
        const parsedBold = validateChatFontBoolean(body.chatFontBold);
        if (parsedBold === null) {
          return res.status(400).json({ error: 'Invalid bold font option.' });
        }
        nextBold = parsedBold;
      }

      if (body.chatFontItalic !== undefined) {
        const parsedItalic = validateChatFontBoolean(body.chatFontItalic);
        if (parsedItalic === null) {
          return res.status(400).json({ error: 'Invalid italic font option.' });
        }
        nextItalic = parsedItalic;
      }

      const updateFields = {
        roomId: String(roomId),
        chatFont: validFont,
      };
      if (body.chatFontBold !== undefined) updateFields.chatFontBold = nextBold;
      if (body.chatFontItalic !== undefined) updateFields.chatFontItalic = nextItalic;

      const prevDoc = await ChatState.findOneAndUpdate(
        { roomId: String(roomId) },
        { $set: updateFields },
        { upsert: true, returnDocument: 'before' }
      ).lean();

      const previousFont = sanitizeChatFontId(prevDoc?.chatFont ?? roomState.chatFont);
      const previousBold = sanitizeChatFontBoolean(prevDoc?.chatFontBold ?? roomState.chatFontBold);
      const previousItalic = sanitizeChatFontBoolean(prevDoc?.chatFontItalic ?? roomState.chatFontItalic);

      // Preserve existing DB bold/italic flags when caller omitted them on a cold room state
      if (body.chatFontBold === undefined) nextBold = previousBold;
      if (body.chatFontItalic === undefined) nextItalic = previousItalic;

      roomState.chatFont = validFont;
      roomState.chatFontBold = nextBold;
      roomState.chatFontItalic = nextItalic;
      roomState.chatFontLoaded = true;

      const payload = JSON.stringify({
        type: 'room_font_updated',
        chatFont: validFont,
        chatFontBold: nextBold,
        chatFontItalic: nextItalic,
        roomId,
      });
      if (wss && wss.clients) {
        wss.clients.forEach((client) => {
          if (client.readyState === 1 && !client.isAdmin && client.roomId === roomId) {
            try {
              client.send(payload);
            } catch (_) {}
          }
        });
      }

      const didChange =
        previousFont !== validFont ||
        previousBold !== nextBold ||
        previousItalic !== nextItalic;

      if (didChange) {
        const formatStyle = (b, i) => {
          const parts = [];
          if (b) parts.push('bold');
          if (i) parts.push('italic');
          return parts.length ? ` (${parts.join('+')})` : '';
        };
        const logActor = req.isSuperAdmin ? 'Super Admin' : 'Admin';
        // Never reveal Super Admin identity in a public/custom room's own Live Activity feed
        const activityActor = (roomId === 'me' || roomId === 'global') ? logActor : 'Admin';
        const fromDesc = `${previousFont}${formatStyle(previousBold, previousItalic)}`;
        const toDesc = `${validFont}${formatStyle(nextBold, nextItalic)}`;
        logger.info(`${logActor} changed chat font for room '${roomId}' from '${fromDesc}' to '${toDesc}'.`);

        if (typeof broadcastToAdmins === 'function') {
          broadcastToAdmins(
            roomId,
            'activity',
            `${activityActor} changed chat font from '${fromDesc}' to '${toDesc}'.`
          );
        }
      }

      res.json({
        success: true,
        roomId,
        chatFont: validFont,
        chatFontBold: nextBold,
        chatFontItalic: nextItalic,
      });
    } catch (error) {
      logger.error('Failed to update room chat font:', error);
      res.status(500).json({ error: 'Failed to update room font.' });
    }
  });

  // --- Room Deletion by Room Admin ---
  router.delete('/api/admin/room', adminLimiter, adminAuth, async (req, res) => {
    const roomId = req.roomId;
    if (roomId === 'me' || roomId === 'global') {
      return res.status(403).json({ error: 'Cannot delete the system default rooms.' });
    }
    try {
      const room = await Room.findByIdOrAlias(roomId);
      const roomIdentifiers = Array.from(new Set([roomId, room?.id, room?.alias].filter(Boolean)));
      await purgeRoomAndNotifyClients(roomIdentifiers, { id: room ? room.id : roomId });
      logger.info(`Room '${roomId}' was deleted by its room admin.`);
      if (typeof broadcastToAdmins === 'function') {
        broadcastToAdmins('me', 'activity', `Room '${roomId}' was deleted by its room admin.`);
      }

      res.json({ success: true });
    } catch (error) {
      logger.error('Failed to delete room:', error);
      res.status(500).json({ error: 'Failed to delete room.' });
    }
  });

  return router;
};
