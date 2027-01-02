const mongoose = require('mongoose');
const { ALLOWED_CHAT_FONTS, DEFAULT_CHAT_FONT } = require('../fonts');

const chatStateSchema = new mongoose.Schema({
  roomId: { type: String, required: true, unique: true, default: 'me' },
  frontendHiddenBefore: { type: Date, default: null },
  chatFont: { type: String, enum: ALLOWED_CHAT_FONTS, default: DEFAULT_CHAT_FONT },
  chatFontBold: { type: Boolean, default: false },
  chatFontItalic: { type: Boolean, default: false },
}, { timestamps: true });

const ChatState = mongoose.model('ChatState', chatStateSchema);

module.exports = ChatState;