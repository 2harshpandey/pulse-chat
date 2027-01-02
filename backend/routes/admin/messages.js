const express = require('express');
const mongoose = require('mongoose');
const logger = require('../../logger');
const Message = require('../../models/message');
const MessageEvent = require('../../models/messageEvent');
const AuditLog = require('../../models/auditLog');
const Room = require('../../models/room');
const ChatState = require('../../models/chatState');
const { getRoomState } = require('../../state');
const { adminLimiter, adminAuth, extractIp, toClientMessage, toPublicClientMessage } = require('../../middleware');
const { unpinIfPinned } = require('../../websocket/pinnedManager');
const { batchDeleteCloudinaryAssets, extractMediaRecordsFromEvents } = require('../../security');
const { markRepliesAsDeleted } = require('../../roomAccess');
const { sanitizeChatFontId, sanitizeChatFontBoolean } = require('../../fonts');
const {
  AUDIO_EXT_RE,
  AUDIO_URL_OR_EXT_RE,
  AUDIO_NON_VIDEO_EXT_RE,
  PHOTO_URL_RE,
  PHOTO_EXT_RE,
  PHOTO_TAG_RE,
  VIDEO_URL_RE,
  VIDEO_EXT_RE,
  VIDEO_TAG_RE,
  DOC_URL_RE,
  DOC_EXT_RE,
  DOC_TAG_RE,
} = require('../../mediaTypes');

module.exports = (wss, broadcasts) => {
  const { broadcastToAdmins, broadcast } = broadcasts;
  const router = express.Router();

  const streamJsonArrayExport = async ({ res, cursor, filename, errorMessage, logLabel }) => {
    try {
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Content-Disposition', `attachment; filename=${filename}`);
      res.write('[\n');
      let isFirst = true;
      for await (const doc of cursor) {
        if (!isFirst) {
          res.write(',\n');
        } else {
          isFirst = false;
        }
        res.write(JSON.stringify(doc, null, 2));
      }
      res.write('\n]');
      res.end();
    } catch (err) {
      logger.error(logLabel, err);
      if (!res.headersSent) {
        res.status(500).json({ error: errorMessage });
      } else {
        res.end();
      }
    }
  };

  const appendOrCondition = (query, orClause) => {
    if (query.$and) {
      query.$and.push({ $or: orClause });
    } else if (query.$or) {
      query.$and = [{ $or: query.$or }, { $or: orClause }];
      delete query.$or;
    } else {
      query.$or = orClause;
    }
  };

  // --- Message / History ---
  router.get('/api/admin/messages', adminLimiter, adminAuth, async (req, res) => {
    const roomId = req.roomId;
    const requestedLimit = parseInt(req.query.limit, 10);
    const limit = Number.isFinite(requestedLimit) ? Math.min(Math.max(requestedLimit, 1), 500) : 500;
    const query = { roomId };
    if (req.query.before) {
      const beforeDate = new Date(req.query.before);
      if (!Number.isNaN(beforeDate.getTime())) {
        query.createdAt = { $lt: beforeDate };
      }
    }
    const messages = await Message.find(query).sort({ createdAt: -1 }).limit(limit).lean();
    res.json(messages.reverse().map(toClientMessage));
  });

  // Read-only chat preview for authenticated admins (zero temp links, user records, or audit logs).
  // Uses toPublicClientMessage so deleted/vanished items match the exact user-facing tombstone UI.
  router.get('/api/admin/chat-preview', adminLimiter, adminAuth, async (req, res) => {
    try {
      const roomId = req.roomId;
      const rawLimit = req.query.limit;
      if (rawLimit !== undefined && typeof rawLimit !== 'string') {
        return res.status(400).json({ error: 'Invalid limit parameter.' });
      }
      const requestedLimit = rawLimit !== undefined ? parseInt(rawLimit, 10) : 100;
      const limit = Number.isFinite(requestedLimit) ? Math.min(Math.max(requestedLimit, 1), 100) : 100;

      const query = { roomId };
      if (req.query.before !== undefined) {
        if (typeof req.query.before !== 'string' || !req.query.before.trim()) {
          return res.status(400).json({ error: 'Invalid before cursor.' });
        }
        const beforeDate = new Date(req.query.before);
        if (Number.isNaN(beforeDate.getTime())) {
          return res.status(400).json({ error: 'Invalid before cursor.' });
        }
        query.createdAt = { $lt: beforeDate };
      }

      const docs = await Message.find(query).sort({ createdAt: -1 }).limit(limit + 1).lean();
      const hasMore = docs.length > limit;
      const pageDocs = hasMore ? docs.slice(0, limit) : docs;
      const ordered = pageDocs.reverse();
      const oldestDoc = ordered.length > 0 ? ordered[0] : null;
      const oldestCursorRaw = oldestDoc?.createdAt || oldestDoc?.timestamp || null;
      const oldestCursor = oldestCursorRaw ? new Date(oldestCursorRaw).toISOString() : null;

      const roomState = getRoomState(roomId);
      if (!roomState.chatFontLoaded && mongoose.connection.readyState === 1) {
        try {
          const fontDoc = await ChatState.findOne({ roomId }).select('chatFont chatFontBold chatFontItalic').lean();
          roomState.chatFont = sanitizeChatFontId(fontDoc?.chatFont ?? roomState.chatFont);
          roomState.chatFontBold = sanitizeChatFontBoolean(fontDoc?.chatFontBold ?? roomState.chatFontBold);
          roomState.chatFontItalic = sanitizeChatFontBoolean(fontDoc?.chatFontItalic ?? roomState.chatFontItalic);
          roomState.chatFontLoaded = true;
        } catch (fontErr) {
          logger.warn('Failed to hydrate chatFont for chat-preview:', fontErr?.message);
        }
      }
      const now = Date.now();
      const pinnedMessages = Array.isArray(roomState?.pinnedMessages)
        ? roomState.pinnedMessages
            .filter((p) => {
              if (!p || typeof p.id !== 'string' || !p.id) return false;
              const exp = p.expiresAt ? new Date(p.expiresAt).getTime() : null;
              return !exp || Number.isNaN(exp) || exp > now;
            })
            .map((p) => ({ id: p.id }))
        : [];

      res.json({
        messages: ordered.map(toPublicClientMessage),
        hasMore,
        oldestCursor,
        pinnedMessages,
        chatFont: sanitizeChatFontId(roomState?.chatFont),
        chatFontBold: sanitizeChatFontBoolean(roomState?.chatFontBold),
        chatFontItalic: sanitizeChatFontBoolean(roomState?.chatFontItalic),
      });
    } catch (err) {
      logger.error('Failed to load admin chat preview:', err);
      res.status(500).json({ error: 'Failed to load chat preview.' });
    }
  });

  router.get('/api/admin/export-full-db', adminLimiter, adminAuth, async (req, res) => {
    if (!req.isSuperAdmin) return res.status(403).json({ error: 'Forbidden' });
    logger.info('Super Admin exported full database backup.');
    broadcastToAdmins('me', 'activity', 'Super Admin exported full database backup.');
    const cursor = Message.find({}).sort({ createdAt: 1 }).lean().cursor();
    return streamJsonArrayExport({
      res,
      cursor,
      filename: 'pulse_full_db_export.json',
      errorMessage: 'Failed to export full database',
      logLabel: 'Failed to export full database:',
    });
  });

  router.get('/api/admin/export-all-messages', adminLimiter, adminAuth, async (req, res) => {
    try {
      if (!req.isSuperAdmin || (req.roomId !== 'me' && req.roomId !== 'global')) {
        return res.status(403).json({ error: 'Forbidden: Super Admin only' });
      }
      logger.info('Super Admin exported all rooms message logs.');
      broadcastToAdmins('me', 'activity', 'Super Admin exported all rooms message logs.');
      const [rooms, totalMessages] = await Promise.all([
        Room.find({}, 'id name alias').sort({ createdAt: -1 }).limit(1000).lean(),
        Message.countDocuments({})
      ]);

      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Content-Disposition', 'attachment; filename=all_rooms_messages_export.json');

      res.write('{\n');
      res.write(`  "exportedAt": ${JSON.stringify(new Date().toISOString())},\n`);
      res.write(`  "totalMessages": ${totalMessages},\n`);
      res.write('  "rooms": {\n');

      const roomDefinitions = [
        { id: 'me', name: 'Super Admin Private Room (me)', alias: null },
        { id: 'global', name: 'Global Room (global)', alias: null },
        ...rooms.map(r => ({ id: r.id, name: r.name, alias: r.alias }))
      ];

      const activeRoomIds = await Message.distinct('roomId');
      for (const rid of activeRoomIds) {
        if (!roomDefinitions.some(r => r.id === rid)) {
          roomDefinitions.push({ id: rid, name: `Unknown Room (${rid})`, alias: null });
        }
      }

      for (let i = 0; i < roomDefinitions.length; i++) {
        const rDef = roomDefinitions[i];
        const isLastRoom = i === roomDefinitions.length - 1;
        res.write(`    ${JSON.stringify(rDef.id)}: {\n`);
        res.write(`      "roomName": ${JSON.stringify(rDef.name)},\n`);
        if (rDef.alias) {
          res.write(`      "alias": ${JSON.stringify(rDef.alias)},\n`);
        }
        res.write('      "messages": [\n');

        let isFirstMsg = true;
        const msgCursor = Message.find({ roomId: rDef.id }).sort({ createdAt: 1 }).lean().cursor();
        for await (const msg of msgCursor) {
          if (!isFirstMsg) {
            res.write(',\n');
          } else {
            isFirstMsg = false;
          }
          const formatted = JSON.stringify(msg, null, 2).split('\n').map(l => '        ' + l).join('\n');
          res.write(formatted);
        }

        res.write('\n      ]\n');
        res.write(`    }${isLastRoom ? '' : ','}\n`);
      }

      res.write('  }\n');
      res.write('}\n');
      res.end();
    } catch (error) {
      logger.error('Failed to export all messages:', error);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to export all messages' });
      } else {
        res.end();
      }
    }
  });

  router.get('/api/admin/export-messages', adminLimiter, adminAuth, async (req, res) => {
    const roomId = req.roomId;
    logger.info(`Message logs exported for room '${roomId}' by ${req.isSuperAdmin ? 'Super Admin' : 'Admin'}.`);
    broadcastToAdmins(roomId, 'activity', 'Admin exported room message logs.');
    const cursor = Message.find({ roomId }).sort({ createdAt: 1 }).lean().cursor();
    return streamJsonArrayExport({
      res,
      cursor,
      filename: 'messages_export.json',
      errorMessage: 'Failed to export messages',
      logLabel: 'Failed to export messages:',
    });
  });

  const syncedRooms = new Set();

  const syncLegacyMessages = async (roomId) => {
    if (syncedRooms.has(roomId)) return;
    try {
      const messageCount = await Message.countDocuments({ roomId });
      if (messageCount === 0) {
        syncedRooms.add(roomId);
        return;
      }

      const eventCount = await MessageEvent.countDocuments({ roomId, type: 'create' });
      if (eventCount < messageCount) {
        const existingEvents = await MessageEvent.find({ roomId, type: 'create' }, { 'message.id': 1, messageId: 1 }).lean();
        const existingIdSet = new Set(
          existingEvents.map(e => e.messageId || e.message?.id).filter(Boolean)
        );

        const cursor = Message.find({ roomId }).sort({ createdAt: 1 }).cursor();
        const batch = [];
        for await (const m of cursor) {
          if (!existingIdSet.has(m.id) && !(m.isDeleted && m.deletedBy === 'admin')) {
            batch.push({
              roomId,
              type: 'create',
              messageId: m.id,
              message: typeof m.toObject === 'function' ? m.toObject() : m,
              userId: m.userId || m.sender || 'unknown',
              username: m.username || 'Unknown',
              timestamp: m.createdAt || m.timestamp || new Date(),
              createdAt: m.createdAt || m.timestamp || new Date(),
            });
            if (batch.length >= 200) {
              await MessageEvent.insertMany(batch, { ordered: false }).catch(() => {});
              batch.length = 0;
            }
          }
        }
        if (batch.length > 0) {
          await MessageEvent.insertMany(batch, { ordered: false }).catch(() => {});
        }
      }

      // Synchronize any deleted messages so MessageEvent accurately reflects user deletion
      const deletedMessages = await Message.find({ roomId, isDeleted: true }).sort({ createdAt: -1 }).limit(100).lean();
      if (deletedMessages.length > 0) {
        const deletedIds = deletedMessages.map(m => m.id);

        // 1. Batch update message.isDeleted across existing events
        await MessageEvent.updateMany(
          { roomId, $or: [{ messageId: { $in: deletedIds } }, { 'message.id': { $in: deletedIds } }] },
          { $set: { 'message.isDeleted': true } }
        ).catch(() => {});

        // 2. Find all existing delete events for these IDs in one query
        const existingDelEvents = await MessageEvent.find({
          roomId,
          type: { $in: ['delete_everyone', 'delete'] },
          $or: [{ messageId: { $in: deletedIds } }, { 'message.id': { $in: deletedIds } }]
        }).lean();
        const coveredIds = new Set();
        for (const ev of existingDelEvents) {
          if (ev.messageId) coveredIds.add(ev.messageId);
          if (ev.message?.id) coveredIds.add(ev.message.id);
        }

        const missingDeleteMsgs = deletedMessages.filter(m => !coveredIds.has(m.id));
        if (missingDeleteMsgs.length > 0) {
          const missingIds = missingDeleteMsgs.map(m => m.id);
          const createEvents = await MessageEvent.find({
            roomId,
            type: 'create',
            $or: [{ messageId: { $in: missingIds } }, { 'message.id': { $in: missingIds } }]
          }).lean();
          const createEventMap = new Map();
          for (const ev of createEvents) {
            const id = ev.messageId || ev.message?.id;
            if (id) createEventMap.set(id, ev);
          }

          const newDeleteEvents = missingDeleteMsgs.map(delMsg => {
            const existingCreate = createEventMap.get(delMsg.id);
            return {
              roomId,
              type: 'delete_everyone',
              messageId: delMsg.id,
              userId: delMsg.deletedBy || delMsg.userId || delMsg.sender || 'unknown',
              username: delMsg.username || delMsg.sender || 'Unknown',
              deletedContent: {
                text: existingCreate?.message?.text || delMsg.text || 'Message deleted by user',
                url: existingCreate?.message?.url || delMsg.url,
                originalName: existingCreate?.message?.originalName || delMsg.originalName,
                type: existingCreate?.message?.type || delMsg.type,
              },
              timestamp: delMsg.updatedAt || delMsg.createdAt || new Date(),
              createdAt: delMsg.updatedAt || delMsg.createdAt || new Date(),
            };
          });

          await MessageEvent.insertMany(newDeleteEvents, { ordered: false }).catch(() => {});
        }
      }
      syncedRooms.add(roomId);
    } catch (err) {
      logger.error('Error syncing legacy messages to MessageEvent:', err);
    }
  };

  router.get('/api/admin/history', adminLimiter, adminAuth, async (req, res) => {
    const roomId = req.roomId;

    if (!req.query.before) {
      await syncLegacyMessages(roomId);
    }

    const query = { roomId };
    if (req.query.before) {
      const beforeDate = new Date(req.query.before);
      if (!Number.isNaN(beforeDate.getTime())) {
        query.createdAt = { $lt: beforeDate };
      }
    }

    const { type, messageId, user, content } = req.query;

    if (type) {
      const typeLower = String(type).toLowerCase().trim();
      if (typeLower === 'photo') {
        query.type = 'create';
        query.$or = [
          { 'message.type': 'image' },
          { 'message.mimeType': /^image\//i },
          { 'message.url': PHOTO_URL_RE },
          { 'message.originalName': PHOTO_EXT_RE },
          { 'message.text': PHOTO_TAG_RE },
        ];
      } else if (typeLower === 'video') {
        query.type = 'create';
        query['message.type'] = { $ne: 'audio' };
        query['message.originalName'] = { $not: AUDIO_NON_VIDEO_EXT_RE };
        query.$or = [
          { 'message.type': 'video' },
          { 'message.mimeType': /^video\//i },
          { 'message.url': VIDEO_URL_RE },
          { 'message.originalName': VIDEO_EXT_RE },
          { 'message.text': VIDEO_TAG_RE },
        ];
      } else if (typeLower === 'audio' || typeLower === 'voice') {
        query.type = 'create';
        query.$or = [
          { 'message.type': 'audio' },
          { 'message.mimeType': /^audio\//i },
          { 'message.url': AUDIO_URL_OR_EXT_RE },
          { 'message.originalName': AUDIO_EXT_RE },
          { 'message.originalName': /voice-message/i },
        ];
      } else if (typeLower === 'gif') {
        query.type = 'create';
        query.$or = [
          { 'message.type': 'gif' },
          { 'message.url': /giphy\.com/i },
          { 'message.text': '[GIF]' },
          { 'message.originalName': /\.gif$/i },
        ];
      } else if (typeLower === 'document') {
        query.type = 'create';
        query.$or = [
          { 'message.type': { $in: ['file', 'document'] } },
          { 'message.url': DOC_URL_RE },
          { 'message.originalName': DOC_EXT_RE },
          { 'message.text': DOC_TAG_RE },
        ];
      } else if (typeLower === 'pinned') {
        const roomState = getRoomState(roomId);
        const statePins = (roomState && Array.isArray(roomState.pinnedMessages)) ? roomState.pinnedMessages : [];

        const now = new Date();
        const dbPinned = await Message.find({
          roomId,
          'pinned.pinnedAt': { $ne: null },
          isDeleted: { $ne: true },
          vanished: { $ne: true },
          $or: [
            { 'pinned.expiresAt': null },
            { 'pinned.expiresAt': { $gt: now } }
          ]
        }).sort({ 'pinned.pinnedAt': -1 }).lean();

        const allPinnedMap = new Map();
        for (const msg of dbPinned) {
          if (msg && msg.id) {
            allPinnedMap.set(msg.id, msg);
          }
        }
        for (const msg of statePins) {
          if (
            msg &&
            msg.id &&
            !allPinnedMap.has(msg.id) &&
            !msg.isDeleted &&
            !msg.vanished &&
            (!msg.pinned?.expiresAt || new Date(msg.pinned.expiresAt) > now)
          ) {
            allPinnedMap.set(msg.id, msg);
          }
        }

        const pinnedIds = Array.from(allPinnedMap.keys());
        if (pinnedIds.length === 0) {
          return res.json({
            events: [],
            hasMore: false,
            oldestCreatedAt: null,
          });
        }

        const existingEvents = await MessageEvent.find({
          roomId,
          type: 'create',
          $or: [
            { messageId: { $in: pinnedIds } },
            { 'message.id': { $in: pinnedIds } }
          ]
        }).sort({ createdAt: -1 }).lean();

        const foundEventMsgIds = new Set(
          existingEvents.map(e => e.messageId || e.message?.id).filter(Boolean)
        );

        const combinedEvents = [...existingEvents];
        for (const [id, msg] of allPinnedMap.entries()) {
          if (!foundEventMsgIds.has(id)) {
            combinedEvents.push({
              _id: msg._id || id,
              roomId: msg.roomId || roomId,
              type: 'create',
              messageId: msg.id || id,
              message: msg,
              userId: msg.userId || msg.sender || 'unknown',
              username: msg.username || 'Unknown',
              timestamp: msg.createdAt || msg.timestamp || new Date(),
              createdAt: msg.createdAt || msg.timestamp || new Date(),
            });
          }
        }

        combinedEvents.forEach(evt => {
          const pinData = allPinnedMap.get(evt.messageId || evt.message?.id);
          if (pinData && pinData.pinned) {
            if (!evt.message) evt.message = {};
            evt.message.pinned = pinData.pinned;
          }
        });

        let finalEvents = combinedEvents;
        if (messageId) {
          const mIdLower = String(messageId).toLowerCase().trim();
          finalEvents = finalEvents.filter(e => (e.messageId || e.message?.id || '').toLowerCase().includes(mIdLower));
        }
        if (user) {
          const uLower = String(user).toLowerCase().trim();
          finalEvents = finalEvents.filter(e => (e.username || '').toLowerCase().includes(uLower) || (e.userId || '').toLowerCase().includes(uLower));
        }
        if (content) {
          const cLower = String(content).toLowerCase().trim();
          finalEvents = finalEvents.filter(e => (e.message?.text || '').toLowerCase().includes(cLower));
        }

        finalEvents.sort((a, b) => new Date(b.timestamp || b.createdAt).getTime() - new Date(a.timestamp || a.createdAt).getTime());

        return res.json({
          events: finalEvents,
          hasMore: false,
          oldestCreatedAt: null,
        });
      } else if (typeLower === 'deleted_by_admin') {
        query.$or = [
          { 'message.deletedBy': 'admin' },
          { 'message.vanished': true },
        ];
      } else if (['create', 'edit', 'upload', 'delete_everyone'].includes(typeLower)) {
        if (typeLower === 'delete_everyone') {
          query.type = { $in: ['delete_everyone', 'delete'] };
        } else {
          query.type = typeLower;
        }
      }
    }

    if (messageId) {
      if (String(messageId).length > 200) return res.status(400).json({ error: 'messageId filter too long' });
      const escaped = String(messageId).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (escaped) {
        appendOrCondition(query, [
          { messageId: { $regex: escaped, $options: 'i' } },
          { 'message.id': { $regex: escaped, $options: 'i' } },
        ]);
      }
    }

    if (user) {
      if (String(user).length > 200) return res.status(400).json({ error: 'user filter too long' });
      const escaped = String(user).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (escaped) {
        appendOrCondition(query, [
          { username: { $regex: escaped, $options: 'i' } },
          { userId: { $regex: escaped, $options: 'i' } },
        ]);
      }
    }

    if (content) {
      if (String(content).length > 200) return res.status(400).json({ error: 'content filter too long' });
      const escaped = String(content).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (escaped) {
        appendOrCondition(query, [
          { 'message.text': { $regex: escaped, $options: 'i' } },
          { oldText: { $regex: escaped, $options: 'i' } },
          { newText: { $regex: escaped, $options: 'i' } },
          { 'deletedContent.text': { $regex: escaped, $options: 'i' } },
          { 'file.originalname': { $regex: escaped, $options: 'i' } },
        ]);
      }
    }

    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 100, 1), 200);
    const events = await MessageEvent.find(query)
      .sort({ createdAt: -1 })
      .limit(limit * 2 + 1)
      .lean();

    // Deduplicate any duplicate delete_everyone events for the same messageId
    const seenDeleteMsgKeys = new Set();
    const deduplicatedEvents = events.filter(e => {
      if (e.type === 'delete_everyone' || e.type === 'delete') {
        const key = `${e.roomId || roomId}_${e.messageId || e.message?.id}`;
        if (seenDeleteMsgKeys.has(key)) return false;
        seenDeleteMsgKeys.add(key);
      }
      return true;
    });

    const hasMore = deduplicatedEvents.length > limit;
    const batch = hasMore ? deduplicatedEvents.slice(0, limit) : deduplicatedEvents;
    const oldestCreatedAt = batch.length > 0 ? batch[batch.length - 1].createdAt : null;

    res.json({
      events: batch,
      hasMore,
      oldestCreatedAt,
    });
  });

  // --- Bulk Message Actions ---
  router.post('/api/admin/messages/bulk-action', adminLimiter, adminAuth, async (req, res) => {
    const roomId = req.roomId;
    const { messageIds, action, vanish } = req.body || {};

    if (!Array.isArray(messageIds) || messageIds.length === 0) {
      return res.status(400).json({ error: 'No message IDs provided.' });
    }

    const cleanMessageIds = messageIds.filter((id) => typeof id === 'string' && id.trim()).map((id) => id.trim());
    if (cleanMessageIds.length === 0) {
      return res.status(400).json({ error: 'No valid message IDs provided.' });
    }

    if (cleanMessageIds.length > 500) {
      return res.status(400).json({ error: 'Cannot process more than 500 messages at once.' });
    }

    if (!['hide', 'delete'].includes(action)) {
      return res.status(400).json({ error: 'Invalid action.' });
    }

    if (vanish && (!req.isSuperAdmin && roomId !== 'me')) {
      return res.status(403).json({ error: 'Forbidden: Vanish requires Super Admin privileges' });
    }

    try {
      // 1. Separate hex ObjectIds (24-char hex) from regular string message IDs
      const objectIds = cleanMessageIds.filter((id) => /^[0-9a-fA-F]{24}$/.test(id));
      const resolvedIds = new Set(cleanMessageIds);

      // 2. Query MessageEvent and Message to resolve linked IDs for any ObjectIds
      if (objectIds.length > 0) {
        const linkedEvents = await MessageEvent.find({
          roomId,
          _id: { $in: objectIds },
        }).select('messageId message.id file').lean();

        for (const ev of linkedEvents) {
          if (ev.messageId) resolvedIds.add(ev.messageId);
          if (ev.message?.id) resolvedIds.add(ev.message.id);
          if (ev.file?.publicId) resolvedIds.add(ev.file.publicId);
        }

        const linkedMessages = await Message.find({
          roomId,
          _id: { $in: objectIds },
        }).select('id url originalName').lean();

        for (const msg of linkedMessages) {
          if (msg.id) resolvedIds.add(msg.id);
        }
      }

      // 3. For any string ID > 64 chars, also add 64-char truncated slice for legacy compatibility
      for (const id of Array.from(resolvedIds)) {
        if (typeof id === 'string' && id.length > 64) {
          resolvedIds.add(id.slice(0, 64));
        }
      }

      const allTargetMessageIds = Array.from(resolvedIds);

      // 4. Also find any linked events for these target message IDs
      const matchingEvents = await MessageEvent.find({
        roomId,
        $or: [
          { 'message.id': { $in: allTargetMessageIds } },
          { messageId: { $in: allTargetMessageIds } },
          { 'file.publicId': { $in: allTargetMessageIds } },
          ...(objectIds.length > 0 ? [{ _id: { $in: objectIds } }] : []),
        ],
      }).select('_id messageId message.id file').lean();

      const allEventObjectIds = new Set(objectIds);
      for (const ev of matchingEvents) {
        if (ev._id) allEventObjectIds.add(String(ev._id));
        if (ev.messageId) resolvedIds.add(ev.messageId);
        if (ev.message?.id) resolvedIds.add(ev.message.id);
        if (ev.file?.publicId) resolvedIds.add(ev.file.publicId);
      }

      const finalTargetMessageIds = Array.from(resolvedIds);
      const finalEventObjectIds = Array.from(allEventObjectIds);

      const matchingEventQuery = {
        roomId,
        $or: [
          { 'message.id': { $in: finalTargetMessageIds } },
          { messageId: { $in: finalTargetMessageIds } },
          { 'file.publicId': { $in: finalTargetMessageIds } },
          ...(finalEventObjectIds.length > 0 ? [{ _id: { $in: finalEventObjectIds } }] : []),
        ],
      };

      const messageTargetQuery = {
        roomId,
        $or: [
          { id: { $in: finalTargetMessageIds } },
          ...(objectIds.length > 0 ? [{ _id: { $in: objectIds } }] : []),
        ],
      };

      if (action === 'hide') {
        const updatePayload = vanish
          ? { $set: { vanished: true, isDeleted: true, deletedBy: 'admin', pinned: null } }
          : { $set: { isDeleted: true, deletedBy: 'admin', pinned: null } };

        await Message.updateMany(messageTargetQuery, updatePayload);
        await markRepliesAsDeleted(roomId, finalTargetMessageIds, 'admin', 'admin hide');

        const eventPayload = vanish
          ? { $set: { 'message.vanished': true, 'message.isDeleted': true, 'message.deletedBy': 'admin', 'message.pinned': null, vanished: true, isDeleted: true, deletedBy: 'admin' } }
          : { $set: { 'message.isDeleted': true, 'message.deletedBy': 'admin', 'message.pinned': null, isDeleted: true, deletedBy: 'admin' } };

        await MessageEvent.updateMany(matchingEventQuery, eventPayload);

        await unpinIfPinned(wss, roomId, finalTargetMessageIds);

        if (vanish) {
          broadcast(roomId, { type: 'bulk_delete', messageIds: finalTargetMessageIds });
          const auditEntry = await AuditLog.create({
            roomId,
            type: 'messages_deleted_disappear',
            details: { count: messageIds.length, action: 'hide' },
            ip: extractIp(req),
            userAgent: req.headers['user-agent'] || '',
          });
          broadcastToAdmins(roomId, 'audit_log', auditEntry);
          logger.info(`Super Admin vanished ${messageIds.length} message(s) from frontend in room '${roomId}'.`);
          broadcastToAdmins(
            roomId,
            'activity',
            (roomId === 'me' || roomId === 'global')
              ? `${messageIds.length} message(s) vanished from frontend by super admin (retained in DB).`
              : `${messageIds.length} message(s) hidden from chat by admin.`
          );
        } else {
          const updatedMessages = await Message.find({ roomId, id: { $in: finalTargetMessageIds } }).lean();
          broadcast(roomId, { type: 'bulk_update', messages: updatedMessages.map(toPublicClientMessage) });
          const auditEntry = await AuditLog.create({
            roomId,
            type: 'messages_hidden',
            details: { count: messageIds.length },
            ip: extractIp(req),
            userAgent: req.headers['user-agent'] || '',
          });
          broadcastToAdmins(roomId, 'audit_log', auditEntry);
          logger.info(`Admin hid ${messageIds.length} message(s) from frontend in room '${roomId}'.`);
          broadcastToAdmins(roomId, 'activity', `${messageIds.length} message(s) hidden from frontend by admin.`);
        }

        const updatedEvents = await MessageEvent.find(matchingEventQuery).lean();
        broadcastToAdmins(roomId, 'bulk_history_update', { events: updatedEvents });

      } else if (action === 'delete') {
        // Clean up Cloudinary assets from both active Message records and MessageEvent audit records
        // (Message.url may have been unset earlier by user delete_for_everyone)
        try {
          const [messagesWithMedia, eventsWithMedia] = await Promise.all([
            Message.find({
              ...messageTargetQuery,
              url: { $exists: true, $ne: null }
            }).select('id url type').lean(),
            MessageEvent.find(matchingEventQuery)
              .select('messageId message.id message.url message.type deletedContent file')
              .lean(),
          ]);

          const mediaToPurge = [
            ...(messagesWithMedia || []),
            ...extractMediaRecordsFromEvents(eventsWithMedia),
          ];

          if (mediaToPurge.length > 0) {
            batchDeleteCloudinaryAssets(mediaToPurge).catch((err) => {
              logger.warn('Failed to clean up Cloudinary assets during bulk delete:', err.message);
            });
          }
        } catch (mediaErr) {
          logger.warn('Failed to scan messages for Cloudinary assets during bulk delete:', mediaErr.message);
        }

        const allDeletedIds = new Set(finalTargetMessageIds);
        for (const oid of finalEventObjectIds) {
          allDeletedIds.add(oid);
        }

        await MessageEvent.deleteMany(matchingEventQuery);
        broadcastToAdmins(roomId, 'bulk_history_delete', { messageIds: Array.from(allDeletedIds) });

        if (vanish) {
          await markRepliesAsDeleted(roomId, finalTargetMessageIds, 'admin', 'admin vanish');
          await Message.deleteMany(messageTargetQuery);
          await unpinIfPinned(wss, roomId, finalTargetMessageIds);

          broadcast(roomId, { type: 'bulk_delete', messageIds: finalTargetMessageIds });
          const auditEntry = await AuditLog.create({
            roomId,
            type: 'messages_deleted_disappear',
            details: { count: messageIds.length, action: 'delete' },
            ip: extractIp(req),
            userAgent: req.headers['user-agent'] || '',
          });
          broadcastToAdmins(roomId, 'audit_log', auditEntry);
          logger.info(`Super Admin permanently deleted (vanished) ${messageIds.length} message(s) in room '${roomId}'.`);
          broadcastToAdmins(
            roomId,
            'activity',
            (roomId === 'me' || roomId === 'global')
              ? `${messageIds.length} message(s) permanently deleted (vanished) and history scrubbed by super admin.`
              : `${messageIds.length} message(s) deleted by admin.`
          );
        } else {
          await Message.updateMany(
            messageTargetQuery,
            {
              $set: {
                isDeleted: true,
                deletedBy: 'admin',
                text: 'This message has been deleted by an admin.',
                url: null,
                originalName: null,
                size: null,
                type: 'text',
                pinned: null,
              },
            }
          );
          await markRepliesAsDeleted(roomId, finalTargetMessageIds, 'admin', 'admin delete');
          await unpinIfPinned(wss, roomId, finalTargetMessageIds);

          const updatedMessages = await Message.find({ roomId, id: { $in: finalTargetMessageIds } }).lean();
          broadcast(roomId, { type: 'bulk_update', messages: updatedMessages.map(toPublicClientMessage) });

          const auditEntry = await AuditLog.create({
            roomId,
            type: 'messages_deleted_bubble',
            details: { count: messageIds.length },
            ip: extractIp(req),
            userAgent: req.headers['user-agent'] || '',
          });
          broadcastToAdmins(roomId, 'audit_log', auditEntry);
          logger.info(`Admin deleted ${messageIds.length} message(s) (bubble preserved) in room '${roomId}'.`);
          broadcastToAdmins(roomId, 'activity', `${messageIds.length} message(s) scrubbed from database (bubble preserved) and history deleted by admin.`);
        }
      }

      res.json({ success: true, message: `Successfully applied action to ${messageIds.length} message(s).` });
    } catch (error) {
      logger.error('Bulk action error:', error);
      res.status(500).json({ error: 'Failed to perform bulk action.' });
    }
  });

  return router;
};
