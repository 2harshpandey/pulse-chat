'use strict';

const DEFAULT_CHAT_FONT = 'default';

const ALLOWED_CHAT_FONTS = Object.freeze([
  'default',
  'system',
  'inter',
  'poppins',
  'lora',
  'merriweather',
  'jetbrains-mono',
  'cursive',
]);

const ALLOWED_CHAT_FONT_SET = new Set(ALLOWED_CHAT_FONTS);

/**
 * Strictly validates a client-supplied font identifier against the server allowlist.
 * Returns the canonical string ID if valid, or null if invalid.
 * Uses Set membership to remain immune to prototype keys (__proto__, constructor, toString).
 */
const validateChatFontId = (value) => {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return ALLOWED_CHAT_FONT_SET.has(trimmed) ? trimmed : null;
};

/**
 * Returns a guaranteed-safe chat font ID (falls back to 'default' for missing/unknown values).
 */
const sanitizeChatFontId = (value) => validateChatFontId(value) || DEFAULT_CHAT_FONT;

module.exports = {
  DEFAULT_CHAT_FONT,
  ALLOWED_CHAT_FONTS,
  ALLOWED_CHAT_FONT_SET,
  validateChatFontId,
  sanitizeChatFontId,
};
