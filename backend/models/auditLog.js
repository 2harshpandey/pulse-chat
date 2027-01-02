const mongoose = require('mongoose');

const auditLogSchema = new mongoose.Schema({
  roomId: {
    type: String,
    required: true,
    default: 'me',
  },
  type: {
    type: String,
    required: true,
    enum: [
      'user_blocked',
      'user_unblocked',
      'user_force_logged_out',
      'force_logged_out_all',
      'join_failed_blocked',
      'join_failed_lockdown',
      'join_failed_password',
      'join_failed_username_taken',
      'join_failed_rate_limit',
      'potential_bruteforce_detected',
      'potential_admin_bruteforce',
      'admin_auth_failed',
      'temp_link_created',
      'temp_link_revoked',
      'temp_link_used',
      'temp_link_expired_attempt',
      'lockdown_enabled',
      'lockdown_disabled',
      'messages_hidden',
      'messages_deleted_bubble',
      'messages_deleted_disappear',
      'room_deleted',
      'join_password_updated',
      'join_password_removed',
    ],
  },
  details: {
    type: mongoose.Schema.Types.Mixed,
    default: {},
  },
  ip: {
    type: String,
    default: '',
  },
  userAgent: {
    type: String,
    default: '',
  },
  timestamp: {
    type: Date,
    default: Date.now,
  },
}, { timestamps: true });

auditLogSchema.index({ roomId: 1, type: 1 });
auditLogSchema.index({ roomId: 1, timestamp: -1 });
auditLogSchema.index({ timestamp: -1 });

const AuditLog = mongoose.model('AuditLog', auditLogSchema);

module.exports = AuditLog;
