import React, { Suspense } from 'react';
import type { EmojiClickData } from 'emoji-picker-react';

export interface LazyEmojiPickerProps {
  onEmojiClick: (emojiData: EmojiClickData) => void;
  isDark: boolean;
  width?: string | number;
  height?: string | number;
  autoFocusSearch?: boolean;
  lazyLoadEmojis?: boolean;
}

const LazyPickerImpl = React.lazy(async () => {
  const mod = await import('emoji-picker-react');
  const Picker = mod.default;
  const WrappedPicker: React.FC<LazyEmojiPickerProps> = ({
    onEmojiClick,
    isDark,
    width,
    height,
    autoFocusSearch = false,
    lazyLoadEmojis = true,
  }) => (
    <Picker
      onEmojiClick={onEmojiClick}
      autoFocusSearch={autoFocusSearch}
      theme={isDark ? mod.Theme.DARK : mod.Theme.LIGHT}
      emojiStyle={mod.EmojiStyle.NATIVE}
      {...(width !== undefined ? { width } : {})}
      {...(height !== undefined ? { height } : {})}
      lazyLoadEmojis={lazyLoadEmojis}
    />
  );
  return { default: WrappedPicker };
});

export const LazyEmojiPicker: React.FC<LazyEmojiPickerProps> = (props) => {
  const fallbackWidth = props.width ?? 350;
  const fallbackHeight = props.height ?? 420;
  return (
    <Suspense
      fallback={
        <div
          style={{
            width: typeof fallbackWidth === 'number' ? `${fallbackWidth}px` : fallbackWidth,
            height: typeof fallbackHeight === 'number' ? `${fallbackHeight}px` : fallbackHeight,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'var(--bg-elevated)',
            color: 'var(--text-secondary)',
            fontSize: '0.85rem',
            borderRadius: '8px',
          }}
        >
          Loading emojis...
        </div>
      }
    >
      <LazyPickerImpl {...props} />
    </Suspense>
  );
};
