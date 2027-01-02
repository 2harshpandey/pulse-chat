import React from 'react';
import type { Message } from '../../types';
import {
  resolveReplyTargetId,
  resolveAudioDuration,
  audioDurationCache,
  setAudioDurationCache,
  subscribeAudioDuration,
  getDeletedForMeIds,
  isGiphyUrl,
  isUserReplyText,
  wrapEmojis,
} from '../../utils';
import { quoteLog, isTouchDevice } from '../../constants';
import { QuotedMessageContainer, QuotedMediaThumb, QuotedAudioDurationBadge } from '../../ChatStyledComponents';
import { formatAudioDuration } from './AudioMessagePlayer';
import { MediaAlbumIcon } from './MediaAlbumIcon';

export function getDeletedForMeMessageLabel(replyingTo: any): string {
  if (!replyingTo) return 'message';
  const rawUrl = replyingTo.url || '';
  if (isGiphyUrl(rawUrl) || Boolean(rawUrl.match(/\.gif($|\?)/i))) {
    return 'GIF';
  }
  if (
    replyingTo.isGroup ||
    replyingTo.type === 'group' ||
    (typeof replyingTo.mediaCount === 'number' && replyingTo.mediaCount > 1)
  ) {
    return 'media album';
  }
  if (replyingTo.type === 'image' || Boolean(rawUrl.match(/\.(jpg|jpeg|png|webp|avif|bmp)($|\?)/i))) {
    return 'photo';
  }
  if (replyingTo.type === 'video' || Boolean(rawUrl.match(/\.(mp4|webm|mov)($|\?)/i))) {
    return 'video';
  }
  if (replyingTo.type === 'audio' || Boolean(rawUrl.match(/\.(mp3|wav|ogg|m4a|aac|opus|flac)($|\?)/i))) {
    return 'voice message';
  }
  if (replyingTo.type === 'file') {
    return 'file';
  }
  return 'message';
}

interface MessageQuotedPreviewProps {
  msg: Message;
  currentUserId: string;
  sender: 'me' | 'other';
  quotedPreviewThumbUrl: string;
  scrollToMessage: (
    messageId: string,
    sourceMessageId?: string,
    behavior?: 'auto' | 'smooth',
    force?: boolean,
    replyingToPayload?: any
  ) => Promise<{ success: boolean; messages?: Message[] } | void> | void;
  quotedGroupInfo?: { count: number; primaryId: string; caption?: string };
  onOpenQuotedMedia?: (targetId: string, replyingTo?: any, customMessages?: Message[]) => boolean | void;
  onShowToast?: (msg: string) => void;
  constrainWidth?: boolean;
}

export const MessageQuotedPreview: React.FC<MessageQuotedPreviewProps> = React.memo(({
  msg,
  currentUserId,
  sender,
  quotedPreviewThumbUrl,
  scrollToMessage,
  quotedGroupInfo,
  onOpenQuotedMedia,
  onShowToast,
  constrainWidth = false,
}) => {
  const [thumbLoadError, setThumbLoadError] = React.useState(false);
  const [isLocating, setIsLocating] = React.useState(false);

  const [resolvedDuration, setResolvedDuration] = React.useState<number | null>(() => {
    if (msg.replyingTo?.duration && msg.replyingTo.duration > 0) {
      return msg.replyingTo.duration;
    }
    const targetId = msg.replyingTo?.id;
    const targetUrl = msg.replyingTo?.url;
    if (targetId && audioDurationCache.has(targetId)) return audioDurationCache.get(targetId)!;
    if (targetUrl && audioDurationCache.has(targetUrl)) return audioDurationCache.get(targetUrl)!;
    return null;
  });

  React.useEffect(() => {
    setThumbLoadError(false);
  }, [quotedPreviewThumbUrl]);

  React.useEffect(() => {
    if (msg.replyingTo?.type !== 'audio') {
      setResolvedDuration(null);
      return;
    }

    const targetId = msg.replyingTo.id;
    const targetUrl = msg.replyingTo.url;

    // 1. If replyingTo already had duration, use and cache it
    if (msg.replyingTo.duration && msg.replyingTo.duration > 0) {
      setResolvedDuration(msg.replyingTo.duration);
      if (targetId) setAudioDurationCache(targetId, msg.replyingTo.duration);
      if (targetUrl) setAudioDurationCache(targetUrl, msg.replyingTo.duration);
    } else {
      const cached = (targetId && audioDurationCache.get(targetId)) || (targetUrl && audioDurationCache.get(targetUrl));
      if (cached) {
        setResolvedDuration(cached);
      }
    }

    // 2. Subscribe to reactive duration changes
    const unsubscribe = subscribeAudioDuration((key, dur) => {
      if ((targetId && key === targetId) || (targetUrl && key === targetUrl)) {
        setResolvedDuration(dur);
      }
    });

    // 3. If unresolved and we have targetUrl or targetId, trigger resolution
    let active = true;
    if (targetUrl || targetId) {
      resolveAudioDuration(targetUrl, targetId).then((dur) => {
        if (active && dur) {
          setResolvedDuration(dur);
        }
      });
    }

    return () => {
      active = false;
      unsubscribe();
    };
  }, [msg.replyingTo?.id, msg.replyingTo?.url, msg.replyingTo?.type, msg.replyingTo?.duration]);

  if (!msg.replyingTo) return null;

  const isTargetDeleted = Boolean(
    msg.replyingTo?.isDeleted ||
    msg.replyingTo?.text === 'This message has been deleted.' ||
    msg.replyingTo?.text === 'This message has been deleted by an admin.'
  );

  const isIndividualMediaReply = !isTargetDeleted && Boolean(
    (msg.replyingTo?.type === 'image' || msg.replyingTo?.type === 'video') &&
    !msg.replyingTo?.isGroup
  );

  const isGroupReply = !isTargetDeleted && !isIndividualMediaReply && Boolean(
    msg.replyingTo?.isGroup ||
    msg.replyingTo?.type === 'group' ||
    (typeof msg.replyingTo?.mediaCount === 'number' && msg.replyingTo.mediaCount > 1) ||
    quotedGroupInfo
  );

  const groupMediaCount =
    quotedGroupInfo?.count ||
    msg.replyingTo?.mediaCount ||
    2;

  const rawCaption = (quotedGroupInfo?.caption || msg.replyingTo?.text || '').trim();
  const displayCaption = rawCaption && !/^\d+\s+media$/i.test(rawCaption) ? rawCaption : '';

  const previewNode = (
    <QuotedMessageContainer
      $sender={sender}
      data-quote-swipe-ignore
      role="button"
      tabIndex={isTouchDevice() ? undefined : 0}
      style={isLocating ? { cursor: 'wait', opacity: 0.88 } : undefined}
      onPointerDown={(e: React.PointerEvent) => {
        e.stopPropagation();
        e.preventDefault();
      }}
      onMouseDown={(e: React.MouseEvent) => {
        e.stopPropagation();
        e.preventDefault();
      }}
      onKeyDown={(e: React.KeyboardEvent) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          (e.currentTarget as HTMLElement).click();
        }
      }}
      onClick={async (e: React.MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        if (isLocating) return;
        if (!msg.replyingTo) return;

        const replyTargetId = resolveReplyTargetId(msg.replyingTo, msg.id);
        quoteLog('quoted-window click', {
          sourceMessageId: msg.id,
          rawReplyingTo: msg.replyingTo,
          resolvedReplyTargetId: replyTargetId,
        });

        // Guard against clicking target that was deleted for current user session
        const deletedForMeIds = getDeletedForMeIds(currentUserId);
        const isDeletedForMe = Boolean(
          (replyTargetId && deletedForMeIds.has(replyTargetId)) ||
          (msg.replyingTo.id && deletedForMeIds.has(msg.replyingTo.id)) ||
          ((msg.replyingTo as any)._id && deletedForMeIds.has((msg.replyingTo as any)._id)) ||
          ((msg.replyingTo as any).messageId && deletedForMeIds.has((msg.replyingTo as any).messageId)) ||
          ((msg.replyingTo as any).clientTempId && deletedForMeIds.has((msg.replyingTo as any).clientTempId)) ||
          (msg.replyingTo.isDeleted && msg.replyingTo.deletedBy === currentUserId)
        );

        if (isDeletedForMe) {
          const mediaLabel = getDeletedForMeMessageLabel(msg.replyingTo);
          onShowToast?.(`This ${mediaLabel} is deleted by you for your session.`);
          return;
        }

        if (replyTargetId) {
          const isWholeAlbumReply = Boolean(
            isGroupReply ||
            msg.replyingTo.isGroup ||
            msg.replyingTo.type === 'group' ||
            (typeof msg.replyingTo.mediaCount === 'number' && msg.replyingTo.mediaCount > 1)
          );

          const shouldOpenFullscreenMedia = Boolean(
            !isWholeAlbumReply &&
            isIndividualMediaReply &&
            onOpenQuotedMedia
          );

          let opened = false;
          if (shouldOpenFullscreenMedia && onOpenQuotedMedia) {
            opened = Boolean(onOpenQuotedMedia(replyTargetId, msg.replyingTo));
          }
          try {
            setIsLocating(true);
            const navResult = await scrollToMessage(replyTargetId, msg.id, 'auto', true, msg.replyingTo);
            // If target media was not in memory prior to jump (e.g. very old message history batch),
            // open the gallery modal now using the newly loaded messages batch.
            if (
              shouldOpenFullscreenMedia &&
              !opened &&
              onOpenQuotedMedia &&
              navResult &&
              typeof navResult === 'object' &&
              'messages' in navResult &&
              Array.isArray(navResult.messages)
            ) {
              onOpenQuotedMedia(replyTargetId, msg.replyingTo, navResult.messages);
            }
          } finally {
            setIsLocating(false);
          }
        }
      }}
    >
      <div style={{ flex: 1, minWidth: 0 }}>
        <p>{msg.replyingTo.username}</p>
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0, marginTop: '1px' }}>
          <span
            data-chat-font-text={
              isTargetDeleted || (!isGroupReply && isUserReplyText(msg.replyingTo))
                ? 'true'
                : undefined
            }
            style={{
            flex: '0 1 auto',
            minWidth: 0,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            ...(isTargetDeleted ? { fontStyle: 'italic', opacity: 0.7 } : {})
          }}>
            {isTargetDeleted
              ? (msg.replyingTo.deletedBy === 'admin' || msg.replyingTo.text === 'This message has been deleted by an admin.'
                  ? 'This message has been deleted by an admin.'
                  : (msg.replyingTo.deletedBy === currentUserId
                      ? 'You deleted this message.'
                      : 'This message has been deleted.'))
              : isGroupReply ? (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', maxWidth: '100%', minWidth: 0 }}>
                    <MediaAlbumIcon size={13} style={{ opacity: 0.9, flexShrink: 0 }} />
                    <span style={{ fontWeight: 600, flexShrink: 0 }}>{groupMediaCount} media</span>
                    {displayCaption ? (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', flex: '0 1 auto', minWidth: 0, overflow: 'hidden' }}>
                        <span style={{ flexShrink: 0 }}>•</span>
                        <span
                          data-chat-font-text="true"
                          style={{ flex: '0 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                        >
                          {wrapEmojis(displayCaption)}
                        </span>
                      </span>
                    ) : null}
                  </span>
                )
              : msg.replyingTo.text
                ? wrapEmojis(msg.replyingTo.text)
                : (msg.replyingTo.type === 'video' ? 'Video' :
                   msg.replyingTo.type === 'image' ? 'Photo' :
                   msg.replyingTo.type === 'audio' ? 'Voice Message' :
                   msg.replyingTo.type === 'file' ? 'File' : '')}
          </span>
          {!isTargetDeleted && msg.replyingTo.type === 'audio' && Boolean(resolvedDuration && resolvedDuration > 0) && (
            <QuotedAudioDurationBadge
              $sender={sender}
              data-testid="quoted-audio-duration-badge"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <polygon points="5 3 19 12 5 21 5 3" />
              </svg>
              {formatAudioDuration(resolvedDuration!)}
            </QuotedAudioDurationBadge>
          )}
        </div>
      </div>
      {!isTargetDeleted && isGroupReply && (
        <div
          data-testid="quoted-group-media-badge"
          style={{
            width: '40px',
            height: '40px',
            borderRadius: '6px',
            flexShrink: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: sender === 'me' ? 'rgba(255, 255, 255, 0.2)' : 'rgba(59, 130, 246, 0.18)',
            color: sender === 'me' ? '#ffffff' : 'var(--accent-primary, #3b82f6)',
          }}
        >
          <MediaAlbumIcon size={20} />
        </div>
      )}
      {!isTargetDeleted && !isGroupReply && msg.replyingTo.type === 'audio' && (
        <div
          style={{
            width: '40px',
            height: '40px',
            borderRadius: '6px',
            flexShrink: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: sender === 'me' ? 'rgba(255, 255, 255, 0.2)' : 'rgba(59, 130, 246, 0.18)',
            color: sender === 'me' ? '#ffffff' : '#3b82f6',
          }}
        >
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" />
            <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
            <line x1="12" y1="19" x2="12" y2="23" />
            <line x1="8" y1="23" x2="16" y2="23" />
          </svg>
        </div>
      )}
      {!isTargetDeleted && !isGroupReply && (msg.replyingTo.url || quotedPreviewThumbUrl) && (msg.replyingTo.type === 'image' || msg.replyingTo.type === 'video') && (
        quotedPreviewThumbUrl && !thumbLoadError ? (
          <QuotedMediaThumb>
            <img
              src={quotedPreviewThumbUrl}
              alt=""
              loading="lazy"
              decoding="async"
              onError={() => setThumbLoadError(true)}
            />
          </QuotedMediaThumb>
        ) : msg.replyingTo.url ? (
          <QuotedMediaThumb>
            {msg.replyingTo.type === 'video' ? (
              <video
                src={msg.replyingTo.url}
                muted
                playsInline
                preload="metadata"
                style={{ width: '100%', height: '100%', objectFit: 'cover', pointerEvents: 'none' }}
              />
            ) : (
              <img
                src={msg.replyingTo.url}
                alt=""
                loading="lazy"
                decoding="async"
                style={{ width: '100%', height: '100%', objectFit: 'cover' }}
              />
            )}
          </QuotedMediaThumb>
        ) : (
          <div
            style={{
              width: '48px',
              height: '48px',
              borderRadius: '6px',
              flexShrink: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: 'rgba(15, 23, 42, 0.28)',
              border: '1px solid rgba(148, 163, 184, 0.35)',
              color: 'rgba(241, 245, 249, 0.95)',
              fontSize: '0.66rem',
              fontWeight: 600,
              letterSpacing: '0.02em',
              textTransform: 'uppercase',
            }}
          >
            {msg.replyingTo.type === 'video' ? 'Video' : 'Photo'}
          </div>
        )
      )}
    </QuotedMessageContainer>
  );

  if (constrainWidth) {
    return (
      <div
        data-quoted-width-constrain="true"
        style={{ width: 0, minWidth: '100%', maxWidth: '100%' }}
      >
        {previewNode}
      </div>
    );
  }

  return previewNode;
});

MessageQuotedPreview.displayName = 'MessageQuotedPreview';
