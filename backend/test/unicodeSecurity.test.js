const { describe, it } = require('node:test');
const assert = require('node:assert');
const {
  stripBidiControls,
  hasVisibleText,
  normalizeMessageText,
  normalizeUsername,
  toUsernameKey,
  stripFilenameBidiControls,
  getUtf8ByteLength,
  sliceByCodePoints,
} = require('../unicode');
const { sanitizeDownloadFilename } = require('../security');

describe('Unicode & Multilingual Security Utilities', () => {
  it('strips BiDi override/embedding/isolate controls (Trojan Source) while preserving ZWJ emoji and ZWNJ', () => {
    const rloPayload = 'hello\u202Eworld\u202C!\u2066test\u2069';
    assert.strictEqual(stripBidiControls(rloPayload), 'helloworld!test');

    const emojiZwj = '👩‍💻👨‍👩‍👧‍👦';
    assert.strictEqual(normalizeMessageText(emojiZwj), emojiZwj);

    // Persian ZWNJ preserved in message text
    const persian = 'می\u200Cخواهم';
    assert.strictEqual(normalizeMessageText(persian), persian);
  });

  it('rejects invisible/zero-width-only messages in hasVisibleText', () => {
    assert.strictEqual(hasVisibleText(''), false);
    assert.strictEqual(hasVisibleText('   \t\n  '), false);
    assert.strictEqual(hasVisibleText('\u200B\u200C\u200D\u2060\uFEFF'), false);
    assert.strictEqual(hasVisibleText('\u3164\uFFA0\u00AD\u180E\u034F'), false);
    assert.strictEqual(hasVisibleText('\u202E\u202D\u202A\u202C'), false);
  });

  it('accepts all major world scripts and normalizes NFD to NFC', () => {
    const samples = [
      'Café résumé naïve', // Latin diacritics
      'مرحبا بالعالم', // Arabic
      'שלום עולם', // Hebrew
      'سلام دنیا', // Persian
      'ہیلو دنیا', // Urdu
      'नमस्ते दुनिया', // Devanagari
      'வணக்கம் உலகம்', // Tamil
      '你好世界', // Chinese
      'こんにちは世界', // Japanese
      '안녕하세요 세계', // Korean
      'Привет мир', // Cyrillic
      'Γεια σου κόσμε', // Greek
      'สวัสดีชาวโลก', // Thai
      'Xin chào thế giới', // Vietnamese
      '🎉👨‍👩‍👧‍👦🇺🇸', // Emoji + ZWJ + flag
    ];

    for (const s of samples) {
      assert.strictEqual(hasVisibleText(s), true, `Expected visible text for: ${s}`);
      assert.strictEqual(normalizeMessageText(s.normalize('NFD')), s.normalize('NFC'));
    }
  });

  it('prevents username spoofing via zero-width chars, BiDi marks, and NFD/NFC', () => {
    assert.strictEqual(toUsernameKey('Alice\u200B'), toUsernameKey('Alice'));
    assert.strictEqual(toUsernameKey('\u202EAlice\u202C'), toUsernameKey('Alice'));
    assert.strictEqual(toUsernameKey('테스트'.normalize('NFD')), toUsernameKey('테스트'.normalize('NFC')));
    assert.strictEqual(normalizeUsername('  \u200BTest\u202E User  '), 'Test User');
  });

  it('strips RLO/BiDi controls in filenames to block extension spoofing', () => {
    const spoofed = 'invoice_\u202Egnp.exe';
    assert.strictEqual(stripFilenameBidiControls(spoofed), 'invoice_gnp.exe');
    assert.strictEqual(sanitizeDownloadFilename(spoofed), 'invoice_gnp.exe');
  });

  it('computes UTF-8 byte length accurately and slices without splitting surrogate pairs', () => {
    assert.strictEqual(getUtf8ByteLength('🎉'), 4);
    assert.strictEqual(getUtf8ByteLength('한'), 3);
    assert.strictEqual(getUtf8ByteLength('a'), 1);

    const emojis = '🎉🚀🔥✨';
    assert.strictEqual(sliceByCodePoints(emojis, 2), '🎉🚀');
  });
});
