'use strict';

require('dotenv').config();
const http = require('http');
const express = require('express');
const helmet = require('helmet');
const mongoose = require('mongoose');
const { WebSocketServer } = require('ws');
const cors = require('cors');
const cloudinary = require('cloudinary').v2;
const logger = require('./logger');
const connectDB = require('./db');
const ChatState = require('./models/chatState');
const { getRoomState } = require('./state');
const { apiLimiter, diagnosticLimiter } = require('./middleware');
const { initWebSocket } = require('./websocket');
const authRouter = require('./routes/auth');
const roomsRouter = require('./routes/rooms');

// Process-level safety: log unhandled rejections, and log + gracefully exit on uncaughtException
let isShuttingDown = false;
process.on('unhandledRejection', (reason, promise) => {
  logger.error('Unhandled Rejection at:', { promise, reason: reason instanceof Error ? reason.stack : reason });
});
process.on('uncaughtException', (err) => {
  logger.error('Uncaught Exception thrown:', { error: err?.stack || err?.message || String(err) });
  if (isShuttingDown) return;
  isShuttingDown = true;

  // Force exit after 5s so Azure App Service restarts a clean worker even if handles hang
  const forceExitTimer = setTimeout(() => process.exit(1), 5000);
  if (typeof forceExitTimer.unref === 'function') forceExitTimer.unref();

  const closeResources = async () => {
    try {
      if (typeof wss !== 'undefined' && wss) {
        if (wss.clients) {
          for (const client of wss.clients) {
            try {
              client.terminate();
            } catch (_) {}
          }
        }
        await new Promise((resolve) => wss.close(resolve));
      }
    } catch (_) {}
    try {
      if (typeof server !== 'undefined' && server && server.listening) {
        await new Promise((resolve) => server.close(resolve));
      }
    } catch (_) {}
    try {
      if (mongoose.connection && mongoose.connection.readyState !== 0) {
        await mongoose.connection.close(false);
      }
    } catch (_) {}
  };

  void closeResources().finally(() => {
    process.exit(1);
  });
});

// ---------------------------------------------------------------------------
// Cloudinary — configure once at startup so every module that imports
// cloudinary.v2 (security.js, media.js) picks up the credentials.
// ---------------------------------------------------------------------------
cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

// ---------------------------------------------------------------------------
// Global configuration & Allowed Origins
// ---------------------------------------------------------------------------
const { isOriginAllowed, getAllowedOrigins } = require('./security');
const allowedOrigins = getAllowedOrigins();

// ---------------------------------------------------------------------------
// Server setup
// ---------------------------------------------------------------------------
const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({
  server,
  maxPayload: 1024 * 1024, // 1MB maximum frame size to prevent OOM denial-of-service
  verifyClient: (info, callback) => {
    const origin = info.origin || info.req.headers.origin;
    if (isOriginAllowed(origin, info.req)) {
      return callback(true);
    }
    logger.warn(`Blocked cross-origin WebSocket connection from disallowed origin: ${origin}`);
    return callback(false, 403, 'Blocked by CORS policy');
  },
});
const PORT = process.env.PORT || 8080;

// Trust the first reverse proxy (Azure App Service / Load Balancer).
// Without this, express-rate-limit throws ERR_ERL_UNEXPECTED_X_FORWARDED_FOR
// on every rate-limited request because Azure's proxy injects X-Forwarded-For
// but Express defaults to ignoring it. This single setting fixes rate-limiter
// crashes that cause HTTP endpoints (auth, messages, uploads, deletes) to
// return 500, which in turn breaks the send button, scrolling, and reconnection.
app.set('trust proxy', 1);

// Safely patch express.request prototype 'ip' getter to ensure it NEVER throws
// Node.js ERR_INVALID_IP_ADDRESS or evaluates proxy-addr on destroyed/undefined sockets.
const originalIpGetter = Object.getOwnPropertyDescriptor(express.request, 'ip')?.get;
Object.defineProperty(express.request, 'ip', {
  configurable: true,
  enumerable: true,
  get() {
    try {
      const socketIp = this.socket?.remoteAddress || this.connection?.remoteAddress;
      if (!socketIp) return '127.0.0.1';
      const resolved = originalIpGetter ? originalIpGetter.call(this) : socketIp;
      if (!resolved || resolved === 'undefined' || resolved === 'unknown') {
        return socketIp || '127.0.0.1';
      }
      return resolved;
    } catch (_) {
      return this.socket?.remoteAddress || this.connection?.remoteAddress || '127.0.0.1';
    }
  },
});

// Ensure req.ip is safely resolved and memoized on request arrival.
// When clients abruptly disconnect, navigate away, or rapidly refresh, Node.js tears down
// the underlying TCP socket. If req.ip is evaluated after socket destruction, Express's
// proxy-addr getter encounters an undefined socket address and throws/logs
// "invalid IP address: undefined". Caching the resolved IP (or falling back to '127.0.0.1')
// guarantees rate limiters, loggers, and route guards never encounter an undefined IP.
app.use((req, _res, next) => {
  const socketIp = req.socket?.remoteAddress || req.connection?.remoteAddress;
  let resolvedIp = '127.0.0.1';
  try {
    resolvedIp = (socketIp ? req.ip : null) || socketIp || '127.0.0.1';
  } catch (_) {
    resolvedIp = socketIp || '127.0.0.1';
  }
  if (!resolvedIp || resolvedIp === 'undefined' || resolvedIp === 'unknown') {
    resolvedIp = '127.0.0.1';
  }
  Object.defineProperty(req, 'ip', {
    value: resolvedIp,
    configurable: true,
    writable: true,
  });
  next();
});

// ---------------------------------------------------------------------------
// Global middleware
// ---------------------------------------------------------------------------

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:", "blob:", "https://res.cloudinary.com", "https://*.giphy.com", "https://*.ytimg.com", "https://*.google.com"],
      mediaSrc: ["'self'", "blob:", "https://res.cloudinary.com"],
      connectSrc: ["'self'", "wss:", "ws:", "https://res.cloudinary.com", "https://*.giphy.com"],
      frameSrc: ["'self'", "https://www.youtube.com", "https://www.youtube-nocookie.com"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
    },
  },
  crossOriginEmbedderPolicy: false,
}));
app.use(cors((req, callback) => {
  const origin = req.headers.origin;
  if (!isOriginAllowed(origin, req)) {
    logger.warn(`Blocked cross-origin HTTP request from disallowed origin: ${origin}`);
    return callback(new Error(`Blocked by CORS policy: origin '${origin}' is not allowed`));
  }
  const hasExplicitOrigins = Boolean(allowedOrigins && allowedOrigins.length > 0 && !allowedOrigins.includes('*'));
  return callback(null, {
    origin: true,
    credentials: hasExplicitOrigins,
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'DELETE'],
    allowedHeaders: ['Content-Type', 'Authorization', 'x-admin-password', 'x-admin-secret', 'x-room-id', 'x-user-id', 'x-session-token', 'x-room-password', 'Range'],
  });
}));
app.use(express.json({ limit: '1mb' }));
app.use(apiLimiter);

// ---------------------------------------------------------------------------
// WebSocket — initialise before routes so broadcast helpers are available
// ---------------------------------------------------------------------------
const broadcasts = initWebSocket(wss);
const { broadcastToAdmins } = broadcasts;

// Inject broadcast into routers and middleware for audit-log & activity fan-out
authRouter.setBroadcast(broadcastToAdmins);
require('./middleware').setBroadcast(broadcastToAdmins);
roomsRouter.setBroadcast(broadcastToAdmins);

// ---------------------------------------------------------------------------
// Route mounting
// ---------------------------------------------------------------------------
app.get('/health', (_req, res) => res.status(200).send('OK'));
app.get('/health/live', (_req, res) => res.status(200).json({ status: 'alive' }));
app.get('/health/ready', (_req, res) => {
  if (mongoose.connection.readyState !== 1) {
    return res.status(503).json({ status: 'unavailable', db: 'disconnected' });
  }
  return res.status(200).json({ status: 'ready', db: 'connected' });
});
app.get('/', (_req, res) => res.send('PulseChat Server is running!'));

const sanitizeDiagnosticDetails = (details) => {
  if (!details || typeof details !== 'object' || Array.isArray(details)) return undefined;
  const clean = {};
  const entries = Object.entries(details).slice(0, 5);
  for (const [key, val] of entries) {
    const safeKey = String(key).replace(/[\r\n]/g, '').trim().slice(0, 32);
    if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
      clean[safeKey] = typeof val === 'string' ? val.replace(/[\r\n]/g, '').slice(0, 128) : val;
    }
  }
  return Object.keys(clean).length > 0 ? clean : undefined;
};

// Non-blocking diagnostic telemetry endpoint (for page beacons & background telemetry)
app.post('/api/telemetry/diagnostic', diagnosticLimiter, (req, res) => {
  try {
    const diag = req.body || {};
    const cleanStr = (val, max = 64) => String(val || '').replace(/[\r\n]/g, '').trim().slice(0, max);
    const eventName = cleanStr(diag.event || diag.action, 64) || 'client_action';
    const username = cleanStr(diag.username, 50) || 'Anonymous';
    const roomId = cleanStr(diag.roomId, 50) || 'unknown';
    logger.info(`[Client-Diag] [Room: ${roomId}] ${username}: ${eventName}`, {
      telemetry: true,
      roomId,
      userId: cleanStr(diag.userId, 64),
      username,
      details: sanitizeDiagnosticDetails(diag.details)
    });
  } catch (_) {}
  res.status(204).end();
});

// Database readiness check: fail closed with 503 instead of hanging or returning unhandled errors when DB is disconnected
app.use('/api', (_req, res, next) => {
  if (mongoose.connection.readyState !== 1) {
    return res.status(503).json({ error: 'Database service is currently unavailable. Please try again shortly.' });
  }
  next();
});

app.use('/', authRouter);
app.use('/', require('./routes/admin')(wss, broadcasts));
app.use('/', require('./routes/media')(wss, broadcasts));
app.use('/', require('./routes/messageLifecycle')(wss, broadcasts));
app.use('/', require('./routes/messages'));
app.use('/', require('./routes/gifs'));
app.use('/', require('./routes/linkPreview'));
app.use('/', require('./routes/download'));
app.use('/api/rooms', roomsRouter);

// ---------------------------------------------------------------------------
// Load persisted chat state from MongoDB
// ---------------------------------------------------------------------------
const { sanitizeChatFontId, sanitizeChatFontBoolean } = require('./fonts');

let chatStateLoaded = false;
const loadGlobalChatState = async () => {
  if (chatStateLoaded || mongoose.connection.readyState !== 1) return;
  try {
    // Drop orphaned legacy unique index 'key_1' from an older ChatState schema so
    // upserting documents for multiple rooms never fails with E11000 ({ key: null }).
    try {
      await ChatState.collection.dropIndex('key_1');
      logger.info('Dropped orphaned legacy index "key_1" from chatstates collection.');
    } catch (idxErr) {
      if (
        idxErr?.code !== 26 &&
        idxErr?.code !== 27 &&
        idxErr?.codeName !== 'NamespaceNotFound' &&
        idxErr?.codeName !== 'IndexNotFound'
      ) {
        logger.warn('Could not check/drop legacy chatstates index "key_1":', idxErr?.message);
      }
    }

    const states = await ChatState.find({});
    states.forEach(state => {
      const roomState = getRoomState(state.roomId);
      if (state.frontendHiddenBefore) {
        roomState.frontendHiddenBefore = new Date(state.frontendHiddenBefore);
      }
      if (state.chatFont) {
        roomState.chatFont = sanitizeChatFontId(state.chatFont);
      }
      roomState.chatFontBold = sanitizeChatFontBoolean(state.chatFontBold);
      roomState.chatFontItalic = sanitizeChatFontBoolean(state.chatFontItalic);
      roomState.chatFontLoaded = true;
    });
    chatStateLoaded = true;
    logger.info(`Loaded chat state for ${states.length} rooms.`);
  } catch (err) {
    logger.error('Failed to load chat states:', err);
  }
};

// ---------------------------------------------------------------------------
// Start server
// ---------------------------------------------------------------------------
const startServer = async () => {
  const missingSecrets = ['CLIENT_PASSWORD', 'ADMIN_PASSWORD', 'ADMIN_SECRET'].filter((k) => !process.env[k]);
  if (missingSecrets.length > 0) {
    logger.error(`Security warning: missing required environment variable(s): ${missingSecrets.join(', ')}. Protected /me and admin endpoints will fail closed until configured.`);
  }

  await connectDB({ onConnected: loadGlobalChatState });
  await loadGlobalChatState();

  server.listen(PORT, () => {
    logger.info(`Server is listening on port ${PORT}`);
  });

  // Extend the default HTTP socket timeout to 10 minutes.
  // Node.js's built-in default is 5 minutes, but reverse proxies (Azure App Service,
  // nginx) often enforce their own 230-second idle timeout. The final upload chunk
  // triggers a Cloudinary upload that can take 1-3 minutes for large videos on slow
  // mobile connections. Without this, the proxy cuts the connection before the
  // Cloudinary response arrives, causing the frontend to see 'Failed to fetch' and
  // permanently fail the upload with no retry possible.
  server.setTimeout(10 * 60 * 1000); // 10 minutes
  server.keepAliveTimeout = 10 * 60 * 1000;
  server.headersTimeout = 10 * 60 * 1000 + 5000; // Must be > keepAliveTimeout
};

startServer();
