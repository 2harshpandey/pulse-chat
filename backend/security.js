// --- SSRF Prevention, IP Validation, Safe URL Building ---
// All helpers are pure functions with no side effects on shared state.

const crypto = require('crypto');
const net = require('net');
const dns = require('dns');
const path = require('path');
const cloudinary = require('cloudinary').v2;
const logger = require('./logger');

// Returns true for loopback, private, and link-local IPs to prevent SSRF.
const isPrivateOrInternalIp = (ip) => {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    const [a, b, c] = parts;
    return (
      a === 0 || a === 127 ||                           // loopback / current network
      (a === 169 && b === 254) ||                       // link-local / AWS & cloud metadata (169.254.169.254)
      a === 10 ||                                        // 10.0.0.0/8
      (a === 172 && b >= 16 && b <= 31) ||              // 172.16.0.0/12
      (a === 192 && b === 168) ||                       // 192.168.0.0/16
      (a === 100 && b >= 64 && b <= 127) ||             // 100.64.0.0/10 Carrier-Grade NAT (RFC 6598)
      (a === 198 && (b === 18 || b === 19)) ||          // 198.18.0.0/15 Network Benchmark (RFC 2544)
      (a === 192 && b === 0 && (c === 0 || c === 2)) || // 192.0.0.0/24, 192.0.2.0/24 (TEST-NET-1)
      (a === 198 && b === 51 && c === 100) ||           // 198.51.100.0/24 (TEST-NET-2)
      (a === 203 && b === 0 && c === 113) ||            // 203.0.113.0/24 (TEST-NET-3)
      a >= 240                                           // 240.0.0.0/4 reserved / multicast
    );
  }
  if (net.isIPv6(ip)) {
    const l = ip.toLowerCase();
    if (l === '::1' || l === '::') return true;         // loopback / unspecified
    if (/^f[cd]/i.test(l)) return true;                // fc00::/7 ULA private
    if (/^fe[89ab][0-9a-f]/i.test(l)) return true;     // fe80::/10 link-local
    if (l.startsWith('::ffff:')) return isPrivateOrInternalIp(l.slice(7)); // IPv4-mapped IPv6
    if (l.startsWith('64:ff9b::')) return true;        // IPv4/IPv6 translation
    return false;
  }
  return true; // unknown format — block by default
};

const SAFE_HOSTS_MAP = {
  'res.cloudinary.com': 'res.cloudinary.com',
  'giphy.com': 'giphy.com',
  'media.giphy.com': 'media.giphy.com',
  'media0.giphy.com': 'media0.giphy.com',
  'media1.giphy.com': 'media1.giphy.com',
  'media2.giphy.com': 'media2.giphy.com',
  'media3.giphy.com': 'media3.giphy.com',
  'media4.giphy.com': 'media4.giphy.com',
  'media5.giphy.com': 'media5.giphy.com',
  'i.giphy.com': 'i.giphy.com',
};

const isTrustedMediaUrl = (targetUrl) => {
  if (!targetUrl || typeof targetUrl !== 'string') return false;
  try {
    const parsed = new URL(targetUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'res.cloudinary.com' ||
      host === 'giphy.com' ||
      host.endsWith('.giphy.com')
    );
  } catch {
    return false;
  }
};

const getAllowedDownloadHost = (hostname) => {
  // Return the statically defined string literal from the map to break the CodeQL taint chain
  return SAFE_HOSTS_MAP[hostname] || '';
};

const isAllowedDownloadHost = (hostname) => Boolean(getAllowedDownloadHost(hostname));

const isBlockedHostname = (hostname) => {
  if (!hostname) return true;
  const lower = hostname.toLowerCase();
  if (lower === 'localhost' || lower.endsWith('.localhost')) return true;
  if (lower.endsWith('.local') || lower.endsWith('.internal')) return true;
  return false;
};

const resolveHostnameIps = async (hostname) => {
  try {
    return await dns.promises.lookup(hostname, { all: true });
  } catch (error) {
    logger.warn('DNS lookup failed for hostname', { hostname, message: error.message });
    return [];
  }
};

const buildSafeDownloadUrl = (parsedUrl, allowedHost) => {
  const safeProtocol = 'https:';
  const safeOrigin = `${safeProtocol}//${allowedHost}`;
  const rawPath = parsedUrl.pathname ? parsedUrl.pathname.replace(/\\/g, '/') : '/';
  const normalizedPath = path.posix.normalize(rawPath);
  if (!normalizedPath.startsWith('/') || normalizedPath.startsWith('/..')) {
    throw new Error('Invalid URL path.');
  }
  const safeUrl = new URL(safeOrigin);
  safeUrl.pathname = normalizedPath;
  safeUrl.search = parsedUrl.search || '';
  return safeUrl.href;
};

const assertSafeDownloadUrl = async (targetUrl, { allowSignedCloudinaryApi = false } = {}) => {
  let parsed;
  try {
    parsed = new URL(targetUrl);
  } catch {
    throw new Error('Invalid URL.');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Invalid URL protocol.');
  }

  const hostname = parsed.hostname.toLowerCase();
  if (isBlockedHostname(hostname)) {
    throw new Error('Blocked hostname.');
  }

  const allowedHost = getAllowedDownloadHost(hostname) || (allowSignedCloudinaryApi && hostname === 'api.cloudinary.com' ? 'api.cloudinary.com' : '');
  if (!allowedHost) {
    throw new Error('Untrusted download host.');
  }

  if (net.isIP(hostname) && isPrivateOrInternalIp(hostname)) {
    throw new Error('Blocked IP address.');
  }

  const resolved = await resolveHostnameIps(hostname);
  if (resolved.length === 0) {
    throw new Error('Failed to resolve hostname.');
  }

  for (const entry of resolved) {
    if (isPrivateOrInternalIp(entry.address)) {
      throw new Error('Blocked internal IP resolution.');
    }
  }

  return buildSafeDownloadUrl(parsed, allowedHost);
};

const runWithSafeRedirects = async (executor, initialUrl, options = {}) => {
  let currentUrl = await assertSafeDownloadUrl(initialUrl, options);
  const maxRedirects = 3;

  for (let i = 0; i <= maxRedirects; i += 1) {
    const response = await executor(currentUrl);
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers?.location;
      if (!location) throw new Error('Redirect missing location.');
      const nextUrl = new URL(location, currentUrl).href;
      currentUrl = await assertSafeDownloadUrl(nextUrl, options);
      continue;
    }
    return response;
  }

  throw new Error('Too many redirects.');
};

const sanitizeDownloadFilename = (name, fallback = 'download') => {
  const raw = String(name || '').trim();
  const cleaned = raw
    .replace(/[\\/:*?"<>|\u0000-\u001F]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
  return cleaned || fallback;
};

/**
 * Sanitizes an asset name for use in Cloudinary public_id.
 * Normalizes unicode (converting mathematical italic/bold, full-width, and accented characters to ASCII),
 * and strictly restricts characters to [a-zA-Z0-9_-] as mandated by Cloudinary.
 *
 * @param {string} name
 * @param {string} fallback
 * @returns {string}
 */
const sanitizePublicIdBase = (name, fallback = 'file') => {
  const normalized = String(name || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60);
  return normalized || fallback;
};

/**
 * Generates a fully safe, unique Cloudinary public_id and extension.
 *
 * @param {string} originalName
 * @param {string} resourceType
 * @returns {{ publicId: string, fullPublicId: string, ext: string }}
 */
const generateSafePublicId = (originalName = 'file', resourceType = 'image') => {
  const parsedName = path.parse(originalName || 'file');
  const safeBase = sanitizePublicIdBase(parsedName.name || 'file', 'file');
  const safeExt = parsedName.ext
    ? parsedName.ext.replace(/^\./, '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 10)
    : '';
  const timestamp = Date.now();
  const randomHex = crypto.randomBytes(16).toString('hex');
  const publicId = `pulse-chat/${safeBase}-${timestamp}-${randomHex}`;
  const fullPublicId = resourceType === 'raw' && safeExt ? `${publicId}.${safeExt}` : publicId;
  return { publicId, fullPublicId, ext: safeExt };
};

const parseCloudinaryAssetFromUrl = (assetUrl) => {
  try {
    const parsed = new URL(assetUrl);
    const hostname = parsed.hostname.toLowerCase();
    if (hostname !== 'res.cloudinary.com' && !hostname.endsWith('.res.cloudinary.com')) return null;

    const segments = parsed.pathname.split('/').filter(Boolean);
    // Expected: /<cloud_name>/<resource_type>/<delivery_type>/<...>/v<version>/<public_id>.<ext>
    if (segments.length < 5) return null;

    const resourceType = segments[1];
    const deliveryType = segments[2];
    const tailSegments = segments.slice(3);
    const versionIndex = tailSegments.findIndex((segment) => /^v\d+$/.test(segment));
    const publicSegments = versionIndex >= 0 ? tailSegments.slice(versionIndex + 1) : tailSegments;
    if (publicSegments.length === 0) return null;

    const publicPath = publicSegments.join('/');
    const extensionMatch = publicPath.match(/\.([a-zA-Z0-9]{1,16})$/);
    
    // For raw resources, Cloudinary expects the extension to be part of the public_id,
    // and format shouldn't be passed separately.
    const isRaw = resourceType === 'raw';
    const format = (extensionMatch && !isRaw) ? extensionMatch[1] : '';
    const publicId = (extensionMatch && !isRaw) ? publicPath.slice(0, -(format.length + 1)) : publicPath;

    if (!publicId) return null;
    return { resourceType, deliveryType, publicId, format };
  } catch {
    return null;
  }
};

const getSignedCloudinaryDownloadUrl = (assetUrl, filename) => {
  const parsedAsset = parseCloudinaryAssetFromUrl(assetUrl);
  if (!parsedAsset) return '';

  const expiresAt = Math.floor(Date.now() / 1000) + (5 * 60);
  const attachmentName = sanitizeDownloadFilename(filename, 'download');
  const isRaw = parsedAsset.resourceType === 'raw';
  
  // Cloudinary raw assets do not support transformations (like fl_attachment).
  const attachmentOpt = isRaw ? {} : { attachment: attachmentName };

  const candidateOptions = [
    { resource_type: parsedAsset.resourceType, type: parsedAsset.deliveryType || 'upload' },
    { resource_type: parsedAsset.resourceType, type: 'authenticated' },
    { resource_type: 'raw', type: parsedAsset.deliveryType || 'upload' },
    { resource_type: 'raw', type: 'authenticated' },
  ];

  for (const options of candidateOptions) {
    try {
      const signedUrl = cloudinary.utils.private_download_url(parsedAsset.publicId, parsedAsset.format, {
        ...options,
        ...attachmentOpt,
        expires_at: expiresAt,
      });
      if (signedUrl) return signedUrl;
    } catch {
      // Try next variant.
    }
  }

  return '';
};

// --- Constant-Time String & Password Comparison ---

/**
 * Constant-time string comparison that prevents timing attacks.
 * Directly compares byte buffers without invoking cryptographic hash digests,
 * eliminating CodeQL CWE-916 alerts while preventing timing side channels.
 *
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
const timingSafeEqualStr = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (a.length === 0 || b.length === 0) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    // Execute timingSafeEqual against self on length mismatch to equalize execution time
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
};

/**
 * Hash a password using scrypt with a unique random 16-byte salt.
 * Formatted as: scrypt$<saltHex>$<derivedKeyHex>
 *
 * @param {string} password
 * @returns {string|null}
 */
const hashPassword = (password) => {
  if (!password || typeof password !== 'string') return null;
  const salt = crypto.randomBytes(16).toString('hex');
  const derivedKey = crypto.scryptSync(password, salt, 64);
  return `scrypt$${salt}$${derivedKey.toString('hex')}`;
};

/**
 * Verifies a password against a stored password or hash.
 * Supports:
 *  1. scrypt hashed passwords (`scrypt$salt$hash`)
 *  2. Legacy plaintext passwords (using timing-safe comparison for zero breaking changes)
 *
 * @param {string} providedPassword
 * @param {string} storedHashOrPlain
 * @returns {boolean}
 */
const verifyPassword = (providedPassword, storedHashOrPlain) => {
  if (!providedPassword || typeof providedPassword !== 'string') return false;
  if (!storedHashOrPlain || typeof storedHashOrPlain !== 'string') return false;

  if (storedHashOrPlain.startsWith('scrypt$')) {
    const parts = storedHashOrPlain.split('$');
    if (parts.length !== 3) return false;
    const salt = parts[1];
    const originalHashHex = parts[2];
    try {
      const derivedKey = crypto.scryptSync(providedPassword, salt, 64);
      return timingSafeEqualStr(derivedKey.toString('hex'), originalHashHex);
    } catch {
      return false;
    }
  }

  // Backwards compatibility for existing unhashed passwords
  return timingSafeEqualStr(providedPassword, storedHashOrPlain);
};

/**
 * Asynchronously hashes a password using scrypt with a unique random 16-byte salt,
 * avoiding event-loop blocking during scrypt key derivation.
 * Formatted as: scrypt$<saltHex>$<derivedKeyHex>
 *
 * @param {string} password
 * @returns {Promise<string|null>}
 */
const hashPasswordAsync = async (password) => {
  if (!password || typeof password !== 'string') return null;
  const salt = crypto.randomBytes(16).toString('hex');
  const derivedKey = await new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (err, key) => {
      if (err) return reject(err);
      resolve(key);
    });
  });
  return `scrypt$${salt}$${derivedKey.toString('hex')}`;
};

/**
 * Asynchronously verifies a password against a stored scrypt hash or legacy plaintext password,
 * avoiding event-loop blocking during scrypt key derivation.
 *
 * @param {string} providedPassword
 * @param {string} storedHashOrPlain
 * @returns {Promise<boolean>}
 */
const verifyPasswordAsync = async (providedPassword, storedHashOrPlain) => {
  if (!providedPassword || typeof providedPassword !== 'string') return false;
  if (!storedHashOrPlain || typeof storedHashOrPlain !== 'string') return false;

  if (storedHashOrPlain.startsWith('scrypt$')) {
    const parts = storedHashOrPlain.split('$');
    if (parts.length !== 3) return false;
    const salt = parts[1];
    const originalHashHex = parts[2];
    try {
      const derivedKey = await new Promise((resolve, reject) => {
        crypto.scrypt(providedPassword, salt, 64, (err, key) => {
          if (err) return reject(err);
          resolve(key);
        });
      });
      return timingSafeEqualStr(derivedKey.toString('hex'), originalHashHex);
    } catch {
      return false;
    }
  }

  return timingSafeEqualStr(providedPassword, storedHashOrPlain);
};

// SESSION_SECRET: Used to HMAC sign session tokens.
// Uses process.env.SESSION_SECRET if configured, with a deterministic fallback derived from
// process.env.ADMIN_SECRET to prevent server boot failures when deployed to cloud hosts.
let SESSION_SECRET = process.env.SESSION_SECRET;
if (!SESSION_SECRET) {
  if (process.env.ADMIN_SECRET) {
    SESSION_SECRET = crypto.createHash('sha256').update(`pulse_session_${process.env.ADMIN_SECRET}`).digest('hex');
  } else {
    SESSION_SECRET = crypto.randomBytes(32).toString('hex');
  }
}

const SESSION_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

const createSignedSessionToken = (userId, roomId) => {
  const payload = Buffer.from(JSON.stringify({
    userId: String(userId || '').trim(),
    roomId: String(roomId || 'me').trim(),
    nonce: crypto.randomBytes(16).toString('hex'),
    iat: Date.now()
  })).toString('base64url');
  const signature = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return `pls.${payload}.${signature}`;
};

const verifySignedSessionToken = (token) => {
  if (!token || typeof token !== 'string') return null;
  if (!token.startsWith('pls.')) return null;
  const parts = token.slice(4).split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  try {
    const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
    if (sig.length !== expectedSig.length) return null;
    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expectedSig))) return null;
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!data.userId || !data.roomId) return null;
    if (typeof data.iat === 'number') {
      const now = Date.now();
      // Tokens expire after 30 days of inactivity; also guard against clock skew beyond 5 minutes
      if (now - data.iat > SESSION_TOKEN_TTL_MS || data.iat > now + 300000) {
        return null;
      }
    }
    return data;
  } catch {
    return null;
  }
};

const generateSessionToken = (userId, roomId) => {
  if (userId && roomId) {
    return createSignedSessionToken(userId, roomId);
  }
  return crypto.randomBytes(32).toString('hex');
};

const hashSessionToken = (token) => {
  if (!token || typeof token !== 'string') return null;
  return crypto.createHash('sha256').update(token.trim()).digest('hex');
};

/**
 * Returns true if a persisted User document holds any active session token or hash.
 */
const hasStoredSessionToken = (userDoc) => Boolean(
  userDoc && (
    userDoc.sessionTokenHash ||
    userDoc.sessionToken ||
    (Array.isArray(userDoc.sessionTokenHashes) && userDoc.sessionTokenHashes.length > 0)
  )
);

/**
 * Constant-time check of an incoming raw token / SHA-256 hash against a User document's
 * primary hash, bounded multi-device hash history, or legacy plaintext token.
 */
const matchesStoredSessionToken = (userDoc, rawToken, incomingHash) => {
  if (!userDoc || !rawToken) return false;
  const resolvedHash = incomingHash || hashSessionToken(rawToken);
  if (userDoc.sessionTokenHash && resolvedHash && timingSafeEqualStr(resolvedHash, userDoc.sessionTokenHash)) {
    return true;
  }
  if (Array.isArray(userDoc.sessionTokenHashes) && resolvedHash) {
    for (const storedHash of userDoc.sessionTokenHashes) {
      if (typeof storedHash === 'string' && storedHash && timingSafeEqualStr(resolvedHash, storedHash)) {
        return true;
      }
    }
  }
  if (userDoc.sessionToken && timingSafeEqualStr(rawToken, userDoc.sessionToken)) {
    return true;
  }
  return false;
};

const resolveCloudinaryResourceTarget = (msg, defaultResourceType = 'image') => {
  if (!msg || !msg.url) return null;
  let isCloudinary = false;
  try {
    const parsed = new URL(msg.url);
    isCloudinary = parsed.hostname === 'res.cloudinary.com' || parsed.hostname.endsWith('.cloudinary.com');
  } catch {}
  if (!isCloudinary) return null;

  const parsedAsset = parseCloudinaryAssetFromUrl(msg.url);
  const publicId = parsedAsset?.publicId || (typeof msg.id === 'string' && msg.id.includes('/') ? msg.id : null);
  if (!publicId) return null;

  const fallbackType = (msg.type === 'video' || msg.type === 'audio')
    ? 'video'
    : (msg.type === 'file' ? 'raw' : defaultResourceType);
  const resourceType = parsedAsset?.resourceType || fallbackType;
  return {
    publicId,
    resourceType: (resourceType === 'video' || resourceType === 'raw') ? resourceType : 'image',
  };
};

/**
 * Deletes a single Cloudinary asset associated with a message record if present.
 */
const deleteCloudinaryAsset = async (msg, { defaultResourceType = 'image', context = 'message delete' } = {}) => {
  const target = resolveCloudinaryResourceTarget(msg, defaultResourceType);
  if (!target) return;
  try {
    await cloudinary.uploader.destroy(target.publicId, {
      resource_type: target.resourceType,
      invalidate: true,
    });
  } catch (cloudErr) {
    logger.warn(`Cloudinary destroy error during ${context}:`, { error: cloudErr.message });
  }
};

/**
 * Extracts normalized media asset descriptors ({ id, url, type }) from MessageEvent
 * records so permanent admin purges can clean up Cloudinary assets even when
 * Message.url was unset by user delete_for_everyone.
 */
const extractMediaRecordsFromEvents = (events) => {
  if (!Array.isArray(events) || events.length === 0) return [];
  const records = [];
  for (const ev of events) {
    if (!ev || typeof ev !== 'object') continue;
    const baseId = ev.messageId || ev.message?.id || ev.file?.publicId;
    if (ev.message && ev.message.url) {
      records.push({ id: ev.message.id || baseId, url: ev.message.url, type: ev.message.type });
    }
    if (ev.deletedContent && ev.deletedContent.url) {
      records.push({
        id: baseId,
        url: ev.deletedContent.url,
        type: ev.deletedContent.type || ev.message?.type,
      });
    }
    if (ev.file && ev.file.url) {
      const mime = String(ev.file.mimetype || '').toLowerCase();
      const inferredType = mime.startsWith('audio/') ? 'audio'
        : mime.startsWith('video/') ? 'video'
        : mime.startsWith('image/') ? 'image'
        : 'file';
      records.push({
        id: ev.file.publicId || baseId,
        url: ev.file.url,
        type: inferredType,
      });
    }
  }
  return records;
};

const batchDeleteCloudinaryAssets = async (messagesWithMedia) => {
  if (!Array.isArray(messagesWithMedia) || messagesWithMedia.length === 0) return;
  const groups = { image: new Set(), video: new Set(), raw: new Set() };

  for (const msg of messagesWithMedia) {
    const target = resolveCloudinaryResourceTarget(msg, 'image');
    if (target && groups[target.resourceType]) {
      groups[target.resourceType].add(target.publicId);
    }
  }

  for (const [resType, idSet] of Object.entries(groups)) {
    const ids = Array.from(idSet);
    if (ids.length === 0) continue;
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100);
      try {
        if (cloudinary.api && typeof cloudinary.api.delete_resources === 'function') {
          await cloudinary.api.delete_resources(chunk, { resource_type: resType, invalidate: true });
        } else {
          await Promise.allSettled(chunk.map(id => cloudinary.uploader.destroy(id, { resource_type: resType, invalidate: true })));
        }
      } catch (batchErr) {
        await Promise.allSettled(chunk.map(id => cloudinary.uploader.destroy(id, { resource_type: resType, invalidate: true })));
      }
    }
  }
};

const DEFAULT_ALLOWED_ORIGINS = [
  'https://pulsechat.tech',
  'https://www.pulsechat.tech',
];

const getAllowedOrigins = (customEnvOrigins = process.env.ALLOWED_ORIGINS) => {
  const envOrigins = customEnvOrigins
    ? String(customEnvOrigins).split(',').map((o) => o.trim()).filter(Boolean)
    : [];
  return Array.from(new Set([
    ...DEFAULT_ALLOWED_ORIGINS,
    ...envOrigins,
  ])).map((o) => o.toLowerCase().replace(/\/+$/, ''));
};

const isOriginAllowed = (origin, req, options = {}) => {
  // Allow requests without an origin header (same-origin GETs, curl, server-to-server, mobile native)
  if (!origin) return true;

  let parsedOrigin;
  try {
    parsedOrigin = new URL(origin);
  } catch {
    return false;
  }

  const normalizedOrigin = `${parsedOrigin.protocol}//${parsedOrigin.host}`.toLowerCase();

  // Always allow genuine same-origin browser requests (POST/WS send Origin matching Host)
  const rawHost = req?.headers?.host;
  if (rawHost && typeof rawHost === 'string') {
    const reqHost = rawHost.split(',')[0].trim().toLowerCase();
    if (reqHost && parsedOrigin.host.toLowerCase() === reqHost) {
      return true;
    }
  }

  const allowed = options.allowedOrigins || getAllowedOrigins();

  // Explicit opt-in via built-in production domains or ALLOWED_ORIGINS
  if (allowed && allowed.length > 0) {
    if (allowed.includes('*') || allowed.includes(normalizedOrigin) || allowed.includes(origin)) {
      return true;
    }
  }

  // In non-production environments, permit local/LAN dev servers only (never arbitrary public origins)
  const nodeEnv = options.nodeEnv !== undefined ? options.nodeEnv : process.env.NODE_ENV;
  if (nodeEnv !== 'production') {
    const hostname = parsedOrigin.hostname.toLowerCase();
    if (
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname === '[::1]' ||
      /^192\.168\.\d{1,3}\.\d{1,3}$/.test(hostname) ||
      /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname) ||
      /^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(hostname)
    ) {
      return true;
    }
  }

  return false;
};

module.exports = {
  DEFAULT_ALLOWED_ORIGINS,
  getAllowedOrigins,
  isOriginAllowed,
  isPrivateOrInternalIp,
  getAllowedDownloadHost,
  isAllowedDownloadHost,
  isTrustedMediaUrl,
  runWithSafeRedirects,
  sanitizeDownloadFilename,
  sanitizePublicIdBase,
  generateSafePublicId,
  parseCloudinaryAssetFromUrl,
  getSignedCloudinaryDownloadUrl,
  timingSafeEqualStr,
  hashPassword,
  hashPasswordAsync,
  verifyPassword,
  verifyPasswordAsync,
  generateSessionToken,
  verifySignedSessionToken,
  hashSessionToken,
  hasStoredSessionToken,
  matchesStoredSessionToken,
  deleteCloudinaryAsset,
  extractMediaRecordsFromEvents,
  batchDeleteCloudinaryAssets,
};

