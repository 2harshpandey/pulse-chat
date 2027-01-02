export type ChatFontId =
  | 'default'
  | 'system'
  | 'inter'
  | 'poppins'
  | 'lora'
  | 'merriweather'
  | 'jetbrains-mono'
  | 'cursive';

export interface ChatFontOption {
  id: ChatFontId;
  label: string;
  category: 'Modern' | 'Classic' | 'Mono' | 'Cursive';
  tagline: string;
  specimen: string;
  fontFamily: string;
  /** Only set for fonts not already loaded in index.html */
  googleFontsUrl?: string;
  /** Optional optical scale factor for script/handwriting fonts */
  opticalScale?: number;
}

const MULTILINGUAL_FALLBACKS =
  "'Noto Sans', 'Noto Sans Arabic', 'Noto Sans Hebrew', 'Noto Sans Devanagari', 'Noto Sans CJK SC', 'Noto Sans JP', 'Noto Sans KR', 'Noto Sans Thai', 'Apple Color Emoji', 'Segoe UI Emoji', 'Noto Color Emoji'";

export const DEFAULT_CHAT_FONT_ID: ChatFontId = 'default';

export const CHAT_FONT_OPTIONS: ReadonlyArray<ChatFontOption> = Object.freeze([
  {
    id: 'default',
    label: 'Modern Sans',
    category: 'Modern',
    tagline: 'Clean & balanced PulseChat default',
    specimen: 'Aa',
    fontFamily: `'Plus Jakarta Sans', 'Inter', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, ${MULTILINGUAL_FALLBACKS}, sans-serif`,
  },
  {
    id: 'system',
    label: 'System Native',
    category: 'Modern',
    tagline: 'Crisp native device font',
    specimen: 'Aa',
    fontFamily: `system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, Cantarell, 'Helvetica Neue', ${MULTILINGUAL_FALLBACKS}, sans-serif`,
  },
  {
    id: 'inter',
    label: 'Geometric',
    category: 'Modern',
    tagline: 'Minimal & ultra-legible',
    specimen: 'Aa',
    fontFamily: `'Inter', 'Plus Jakarta Sans', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, ${MULTILINGUAL_FALLBACKS}, sans-serif`,
  },
  {
    id: 'poppins',
    label: 'Poppins',
    category: 'Modern',
    tagline: 'Soft, rounded & friendly',
    specimen: 'Aa',
    fontFamily: `'Poppins', 'Plus Jakarta Sans', system-ui, ${MULTILINGUAL_FALLBACKS}, sans-serif`,
    googleFontsUrl:
      'https://fonts.googleapis.com/css2?family=Poppins:ital,wght@0,400;0,500;0,600;0,700;1,400;1,700&display=swap',
  },
  {
    id: 'lora',
    label: 'Lora Serif',
    category: 'Classic',
    tagline: 'Warm, editorial & literary',
    specimen: 'Aa',
    fontFamily: `'Lora', Georgia, 'Times New Roman', ${MULTILINGUAL_FALLBACKS}, serif`,
    googleFontsUrl:
      'https://fonts.googleapis.com/css2?family=Lora:ital,wght@0,400;0,500;0,600;0,700;1,400;1,700&display=swap',
  },
  {
    id: 'merriweather',
    label: 'Merriweather',
    category: 'Classic',
    tagline: 'Classic high-contrast serif',
    specimen: 'Aa',
    fontFamily: `'Merriweather', Georgia, 'Times New Roman', ${MULTILINGUAL_FALLBACKS}, serif`,
    googleFontsUrl:
      'https://fonts.googleapis.com/css2?family=Merriweather:ital,wght@0,400;0,700;1,400;1,700&display=swap',
  },
  {
    id: 'jetbrains-mono',
    label: 'JetBrains Mono',
    category: 'Mono',
    tagline: 'Crisp developer monospace',
    specimen: 'Aa',
    fontFamily: `'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, ${MULTILINGUAL_FALLBACKS}, monospace`,
    googleFontsUrl:
      'https://fonts.googleapis.com/css2?family=JetBrains+Mono:ital,wght@0,400;0,500;0,600;0,700;1,400;1,700&display=swap',
  },
  {
    id: 'cursive',
    label: 'Courgette',
    category: 'Cursive',
    tagline: 'Smooth, legible right-slanted cursive',
    specimen: 'Aa',
    fontFamily: `'Courgette', 'Segoe Script', 'Apple Chancery', ${MULTILINGUAL_FALLBACKS}, cursive`,
    googleFontsUrl:
      'https://fonts.googleapis.com/css2?family=Courgette&display=swap',
    opticalScale: 1.06,
  },
]);

const CHAT_FONT_MAP = new Map<string, ChatFontOption>(
  CHAT_FONT_OPTIONS.map((opt) => [opt.id, opt])
);

const ALLOWED_FONT_HOSTS = new Set(['fonts.googleapis.com']);

/**
 * Resolves any untrusted font ID strictly against the static allowlist Map.
 */
export function resolveChatFont(rawId: unknown): ChatFontOption {
  if (typeof rawId === 'string') {
    const found = CHAT_FONT_MAP.get(rawId.trim());
    if (found) return found;
  }
  return CHAT_FONT_MAP.get(DEFAULT_CHAT_FONT_ID)!;
}

export function sanitizeChatFontId(rawId: unknown): ChatFontId {
  return resolveChatFont(rawId).id;
}

export function sanitizeChatFontBoolean(value: unknown): boolean {
  return value === true;
}

export function formatChatFontStyleLabel(
  label: string,
  bold: boolean,
  italic: boolean
): string {
  const styles: string[] = [];
  if (bold) styles.push('Bold');
  if (italic) styles.push('Italic');
  return styles.length > 0 ? `${label} · ${styles.join(' + ')}` : label;
}

/**
 * Returns the CSS custom properties used by Chat and ChatPreviewTab
 * so both surfaces apply the exact same font stack, scale, weight, and style.
 */
export function getChatFontCssVars(
  rawId: unknown,
  bold = false,
  italic = false
): {
  '--chat-font-family': string;
  '--chat-font-scale': string;
  '--chat-font-weight': string;
  '--chat-font-style': string;
} {
  const activeFont = resolveChatFont(rawId);
  return {
    '--chat-font-family': activeFont.fontFamily,
    '--chat-font-scale': String(activeFont.opticalScale ?? 1),
    '--chat-font-weight': bold ? '700' : '400',
    '--chat-font-style': italic ? 'italic' : 'normal',
  };
}

/**
 * Loads a single Google Font stylesheet on demand, idempotently.
 * Only permits hardcoded static HTTPS URLs from fonts.googleapis.com.
 */
export function ensureChatFontLoaded(rawId: unknown): void {
  if (typeof document === 'undefined') return;
  const option = resolveChatFont(rawId);
  if (!option.googleFontsUrl) return;

  try {
    const parsed = new URL(option.googleFontsUrl);
    if (parsed.protocol !== 'https:' || !ALLOWED_FONT_HOSTS.has(parsed.hostname)) {
      return;
    }
  } catch {
    return;
  }

  const linkId = `pulse-chat-font-${option.id}`;
  const existing = document.getElementById(linkId);
  if (existing instanceof HTMLLinkElement) {
    if (existing.getAttribute('href') !== option.googleFontsUrl) {
      existing.crossOrigin = 'anonymous';
      existing.href = option.googleFontsUrl;
    }
    return;
  }

  const link = document.createElement('link');
  link.id = linkId;
  link.rel = 'stylesheet';
  link.href = option.googleFontsUrl;
  link.crossOrigin = 'anonymous';
  document.head.appendChild(link);
}

/**
 * Loads all optional preview fonts lazily when the Admin Appearance tab opens.
 */
export function ensureAllChatFontPreviewsLoaded(): void {
  if (typeof document === 'undefined') return;
  for (const option of CHAT_FONT_OPTIONS) {
    if (option.googleFontsUrl) {
      ensureChatFontLoaded(option.id);
    }
  }
}
