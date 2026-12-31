'use strict';

// Dangerous bidirectional override / embedding / isolate control characters
// (Trojan Source & filename/URL extension spoofing: LRE, RLE, PDF, LRO, RLO, LRI, RLI, FSI, PDI)
const BIDI_CONTROL_RE = /[\u202A-\u202E\u2066-\u2069]/g;

// Invisible / zero-width / filler characters that should not count as visible message content
// or allow impersonation of existing usernames (note: U+200D ZWJ is intentionally preserved
// inside visible emoji sequences, only stripped when testing whether text has visible content
// or when canonicalizing usernames for uniqueness checks).
const INVISIBLE_TEXT_RE = /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFEFF\uFFA0]/g;

// Additional directional marks stripped from filenames and usernames
const FILENAME_BIDI_MARKS_RE = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;

// Hard UTF-8 byte ceiling for chat message text (5000 chars * up to 4 bytes/char = 20 KB)
const MAX_MESSAGE_CHARS = 5000;
const MAX_MESSAGE_BYTES = 20000;

/**
 * Strips dangerous BiDi override/embedding/isolate controls and lone BOMs.
 * Preserves legitimate script shaping characters (e.g. U+200C ZWNJ for Persian/Indic, U+200D ZWJ for Emoji).
 */
const stripBidiControls = (value) => {
  if (typeof value !== 'string') return '';
  return value.replace(BIDI_CONTROL_RE, '').replace(/\uFEFF/g, '');
};

/**
 * Returns true if the string contains at least one visible (non-whitespace, non-invisible-control) character.
 */
const hasVisibleText = (value) => {
  if (typeof value !== 'string') return false;
  const visibleOnly = value.replace(INVISIBLE_TEXT_RE, '').trim();
  return visibleOnly.length > 0;
};

/**
 * Normalizes user message text to NFC and removes dangerous BiDi override/isolate controls.
 */
const normalizeMessageText = (value) => {
  if (typeof value !== 'string') return '';
  return stripBidiControls(value).normalize('NFC');
};

/**
 * Sanitizes a username for storage/display: NFC-normalized, trimmed, BiDi/invisible controls removed.
 * (Preserves regular spaces inside multi-word display names.)
 */
const normalizeUsername = (value) => {
  if (typeof value !== 'string') return '';
  return value
    .replace(FILENAME_BIDI_MARKS_RE, '')
    .replace(/[\u200B\u200C\u200D\u2060\u00AD\u034F\u180E\u3164\uFFA0]/g, '')
    .normalize('NFC')
    .trim();
};

/**
 * Canonical comparison key for username uniqueness / collision checks (prevents zero-width & NFC/NFD spoofing).
 */
const toUsernameKey = (value) => normalizeUsername(value).toLowerCase();

/**
 * Strips BiDi control & mark characters from filenames so extension spoofing (e.g. RLO) cannot occur.
 */
const stripFilenameBidiControls = (value) => {
  if (typeof value !== 'string') return '';
  return value.replace(FILENAME_BIDI_MARKS_RE, '').normalize('NFC');
};

/**
 * Returns UTF-8 byte length of a string.
 */
const getUtf8ByteLength = (value) => Buffer.byteLength(typeof value === 'string' ? value : '', 'utf8');

/**
 * Truncates a string safely without splitting UTF-16 surrogate pairs.
 */
const sliceByCodePoints = (value, maxLength) => {
  if (typeof value !== 'string' || value.length <= maxLength) return typeof value === 'string' ? value : '';
  return Array.from(value).slice(0, maxLength).join('');
};

module.exports = {
  BIDI_CONTROL_RE,
  INVISIBLE_TEXT_RE,
  MAX_MESSAGE_CHARS,
  MAX_MESSAGE_BYTES,
  stripBidiControls,
  hasVisibleText,
  normalizeMessageText,
  normalizeUsername,
  toUsernameKey,
  stripFilenameBidiControls,
  getUtf8ByteLength,
  sliceByCodePoints,
};
