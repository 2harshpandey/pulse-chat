import React, { useState, useEffect, useCallback, useRef } from 'react';
import styled, { keyframes } from 'styled-components';
import type { AdminController } from '../../hooks';
import {
  CHAT_FONT_OPTIONS,
  DEFAULT_CHAT_FONT_ID,
  formatChatFontStyleLabel,
  resolveChatFont,
  sanitizeChatFontBoolean,
  sanitizeChatFontId,
  ensureAllChatFontPreviewsLoaded,
  type ChatFontId,
  type ChatFontOption,
} from '../../../shared/chatFonts';
import {
  ScrollContainer,
  SettingsCard,
  SettingsCardHeader,
  SettingsTitleGroup,
  SettingsIconBadge,
  SettingsStatusPill,
  SettingsActionRow,
  SettingsPrimaryButton,
  SettingsDangerOutlineButton,
  SettingsInlineAlert,
  SettingsAlertBody,
  SettingsAlertClose,
} from '../../AdminStyledComponents';

export interface AppearanceTabProps {
  admin: AdminController;
}

const cardPop = keyframes`
  from { opacity: 0; transform: translateY(8px) scale(0.985); }
  to   { opacity: 1; transform: translateY(0) scale(1); }
`;

const checkPop = keyframes`
  0%   { transform: scale(0.6); opacity: 0; }
  70%  { transform: scale(1.1); opacity: 1; }
  100% { transform: scale(1); opacity: 1; }
`;

const spin = keyframes`
  to { transform: rotate(360deg); }
`;

const AppearanceShell = styled.div`
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 1.25rem;
  padding-bottom: 1.5rem;

  @media (max-width: 600px) {
    gap: 1rem;
    padding-bottom: 1rem;
  }
`;

const SplitLayout = styled.div`
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(320px, 0.95fr);
  gap: 1.25rem;
  align-items: start;

  @media (max-width: 1024px) {
    grid-template-columns: minmax(0, 1fr);
    gap: 1rem;
  }
`;

const SelectorColumn = styled.div`
  display: flex;
  flex-direction: column;
  gap: 1rem;
  min-width: 0;

  @media (max-width: 1024px) {
    order: 2;
  }
`;

const PreviewColumn = styled.aside`
  position: sticky;
  top: 0;
  min-width: 0;

  @media (max-width: 1024px) {
    position: static;
    order: 1;
  }
`;

const LivePreviewBox = styled.div`
  border-radius: 14px;
  border: 1px solid var(--border-secondary);
  background: var(--bg-primary);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  box-shadow: var(--shadow-sm);
`;

const PreviewHeader = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  flex-wrap: wrap;
  padding: 0.75rem 1rem;
  background: var(--bg-secondary);
  border-bottom: 1px solid var(--border-subtle);
  font-size: 0.72rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text-secondary);
`;

const PreviewMessages = styled.div`
  padding: 1.1rem 1rem;
  display: flex;
  flex-direction: column;
  gap: 0.85rem;

  @media (max-width: 600px) {
    padding: 0.95rem 0.85rem;
  }
`;

const PreviewBubbleRow = styled.div<{ $own?: boolean }>`
  display: flex;
  flex-direction: column;
  align-items: ${(p) => (p.$own ? 'flex-end' : 'flex-start')};
  gap: 4px;
`;

const PreviewSender = styled.span`
  font-size: 0.72rem;
  font-weight: 700;
  color: var(--text-secondary);
  padding: 0 0.25rem;
`;

const PreviewBubble = styled.div<{
  $own?: boolean;
  $fontFamily: string;
  $scale?: number;
  $bold: boolean;
  $italic: boolean;
}>`
  max-width: 92%;
  padding: 0.6rem 0.9rem;
  border-radius: 14px;
  background: ${(p) => (p.$own ? '#3B82F6' : 'var(--bg-message-other)')};
  color: ${(p) => (p.$own ? '#ffffff' : 'var(--text-primary)')};
  border: 1px solid ${(p) => (p.$own ? 'rgba(255,255,255,0.14)' : 'var(--border-secondary)')};
  box-shadow: var(--shadow-sm);
  font-family: ${(p) => p.$fontFamily};
  font-size: ${(p) => (p.$scale ? `${(0.95 * p.$scale).toFixed(3)}rem` : '0.95rem')};
  font-weight: ${(p) => (p.$bold ? 700 : 400)};
  font-style: ${(p) => (p.$italic ? 'italic' : 'normal')};
  line-height: 1.5;
  unicode-bidi: plaintext;
  text-align: start;
  word-break: keep-all;
  overflow-wrap: break-word;
  transition: opacity 0.2s ease, transform 0.2s ease;

  @media (prefers-reduced-motion: reduce) {
    transition: none;
  }
`;

const PreviewTimestamp = styled.span<{ $own?: boolean }>`
  display: block;
  margin-top: 3px;
  font-size: 0.68rem;
  font-weight: 400;
  font-style: normal;
  font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
  text-align: right;
  opacity: ${(p) => (p.$own ? 0.82 : 0.6)};
`;

const PreviewComposer = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.65rem;
  padding: 0.65rem 0.85rem;
  background: var(--bg-secondary);
  border-top: 1px solid var(--border-subtle);
`;

const PreviewInputMock = styled.div<{
  $fontFamily: string;
  $scale?: number;
  $bold: boolean;
  $italic: boolean;
}>`
  flex: 1;
  min-width: 0;
  padding: 0.45rem 0.8rem;
  border-radius: 999px;
  border: 1px solid var(--border-primary);
  background: var(--bg-primary);
  color: var(--text-muted);
  font-family: ${(p) => p.$fontFamily};
  font-size: ${(p) => (p.$scale ? `${(0.86 * p.$scale).toFixed(3)}rem` : '0.86rem')};
  font-weight: ${(p) => (p.$bold ? 700 : 400)};
  font-style: ${(p) => (p.$italic ? 'italic' : 'normal')};
  line-height: 1.35;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
`;

const PreviewSendDot = styled.span`
  width: 30px;
  height: 30px;
  border-radius: 50%;
  background: var(--accent-blue);
  color: #ffffff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;

  svg {
    width: 14px;
    height: 14px;
  }
`;

const StyleSection = styled.div`
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
  padding: 0.9rem 1rem;
  border-radius: 13px;
  border: 1px solid var(--border-secondary);
  background: var(--bg-primary);
  box-shadow: var(--shadow-sm);

  @media (max-width: 520px) {
    padding: 0.78rem 0.8rem;
  }
`;

const StyleSectionHeader = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  flex-wrap: wrap;
`;

const StyleSectionLabel = styled.span`
  font-size: 0.74rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text-secondary);
`;

const StyleSummaryHint = styled.span`
  font-size: 0.74rem;
  font-weight: 600;
  color: var(--text-muted);
`;

const StyleToggleGrid = styled.div`
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.7rem;

  @media (max-width: 440px) {
    grid-template-columns: 1fr;
    gap: 0.55rem;
  }
`;

const StyleToggleButton = styled.button<{ $active: boolean }>`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  width: 100%;
  min-width: 0;
  padding: 0.72rem 0.85rem;
  border-radius: 11px;
  cursor: pointer;
  text-align: left;
  border: 1.5px solid ${(p) => (p.$active ? 'var(--accent-blue)' : 'var(--border-secondary)')};
  background: ${(p) =>
    p.$active
      ? 'linear-gradient(145deg, rgba(59, 130, 246, 0.14), rgba(99, 102, 241, 0.08))'
      : 'var(--bg-secondary)'};
  color: var(--text-primary);
  box-shadow: ${(p) => (p.$active ? '0 0 0 3px rgba(59, 130, 246, 0.14)' : 'var(--shadow-sm)')};
  transition: transform 0.16s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.16s ease, box-shadow 0.18s ease, border-color 0.18s ease;

  &:hover:not(:disabled) {
    transform: translateY(-1px);
    box-shadow: ${(p) =>
      p.$active
        ? '0 0 0 3px rgba(59, 130, 246, 0.2), 0 6px 14px rgba(0, 0, 0, 0.1)'
        : '0 6px 14px rgba(0, 0, 0, 0.08)'};
  }

  &:active:not(:disabled) {
    transform: scale(0.975);
  }

  &:focus-visible {
    outline: 2px solid var(--accent-blue);
    outline-offset: 2px;
  }

  &:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }

  @media (prefers-reduced-motion: reduce) {
    transition: none;
  }
`;

const StyleButtonLeft = styled.span`
  display: inline-flex;
  align-items: center;
  gap: 0.65rem;
  min-width: 0;
`;

const StyleGlyphBadge = styled.span<{ $active: boolean; $glyph: 'B' | 'I' }>`
  width: 34px;
  height: 34px;
  border-radius: 9px;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-family: Georgia, 'Times New Roman', serif;
  font-size: 1.05rem;
  font-weight: ${(p) => (p.$glyph === 'B' ? 800 : 600)};
  font-style: ${(p) => (p.$glyph === 'I' ? 'italic' : 'normal')};
  background: ${(p) => (p.$active ? 'var(--accent-blue)' : 'var(--bg-hover)')};
  color: ${(p) => (p.$active ? '#ffffff' : 'var(--text-heading)')};
  border: 1px solid ${(p) => (p.$active ? 'transparent' : 'var(--border-subtle)')};
  transition: transform 0.18s cubic-bezier(0.34, 1.56, 0.64, 1), opacity 0.18s ease;

  ${StyleToggleButton}:active:not(:disabled) & {
    transform: scale(0.92);
  }

  @media (prefers-reduced-motion: reduce) {
    transition: none;
  }
`;

const StyleMeta = styled.span`
  display: flex;
  flex-direction: column;
  min-width: 0;

  strong {
    font-size: 0.88rem;
    font-weight: 700;
    color: var(--text-heading);
    line-height: 1.2;
  }

  small {
    font-size: 0.72rem;
    color: var(--text-secondary);
    line-height: 1.25;
    margin-top: 2px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
`;

const SwitchTrack = styled.span<{ $active: boolean }>`
  width: 36px;
  height: 20px;
  border-radius: 999px;
  background: ${(p) => (p.$active ? 'var(--accent-blue)' : 'var(--border-secondary)')};
  position: relative;
  flex-shrink: 0;
  transition: opacity 0.18s ease, background-color 0.18s ease;

  &::after {
    content: '';
    position: absolute;
    top: 2px;
    left: 2px;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: #ffffff;
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.24);
    transform: translateX(${(p) => (p.$active ? '16px' : '0px')});
    transition: transform 0.2s cubic-bezier(0.34, 1.56, 0.64, 1);
  }

  @media (prefers-reduced-motion: reduce) {
    transition: none;
    &::after {
      transition: none;
    }
  }
`;

const FontGrid = styled.div`
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.8rem;

  @media (max-width: 520px) {
    gap: 0.6rem;
  }

  @media (max-width: 380px) {
    grid-template-columns: 1fr;
  }
`;

const FontCard = styled.button<{ $selected: boolean; $index: number }>`
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  text-align: left;
  gap: 0.35rem;
  padding: 0.9rem 0.95rem;
  border-radius: 13px;
  cursor: pointer;
  border: 1.5px solid ${(p) => (p.$selected ? 'var(--accent-blue)' : 'var(--border-secondary)')};
  background: ${(p) =>
    p.$selected
      ? 'linear-gradient(145deg, rgba(59, 130, 246, 0.12), rgba(99, 102, 241, 0.06))'
      : 'var(--bg-primary)'};
  color: var(--text-primary);
  box-shadow: ${(p) => (p.$selected ? '0 0 0 3px rgba(59, 130, 246, 0.15)' : 'var(--shadow-sm)')};
  transition: transform 0.18s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.18s ease, box-shadow 0.18s ease;
  animation: ${cardPop} 0.28s cubic-bezier(0.16, 1, 0.3, 1) both;
  animation-delay: ${(p) => `${p.$index * 30}ms`};
  min-width: 0;
  width: 100%;
  height: 100%;

  &:hover:not(:disabled) {
    transform: translateY(-2px);
    box-shadow: ${(p) =>
      p.$selected
        ? '0 0 0 3px rgba(59, 130, 246, 0.2), 0 8px 18px rgba(0, 0, 0, 0.12)'
        : '0 8px 18px rgba(0, 0, 0, 0.1)'};
  }

  &:active:not(:disabled) {
    transform: translateY(0) scale(0.985);
  }

  &:focus-visible {
    outline: 2px solid var(--accent-blue);
    outline-offset: 2px;
  }

  &:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }

  @media (max-width: 520px) {
    padding: 0.72rem 0.75rem;
  }

  @media (prefers-reduced-motion: reduce) {
    animation: none;
    transition: none;
  }
`;

const FontCardTop = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  gap: 0.5rem;
`;

const FontCardMeta = styled.div`
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  flex-shrink: 0;
`;

const FontSpecimen = styled.span<{
  $fontFamily: string;
  $scale?: number;
  $bold: boolean;
  $italic: boolean;
}>`
  font-family: ${(p) => p.$fontFamily};
  font-size: ${(p) => (p.$scale ? `${(1.65 * p.$scale).toFixed(2)}rem` : '1.6rem')};
  font-style: ${(p) => (p.$italic ? 'italic' : 'normal')};
  font-weight: ${(p) => (p.$bold ? 700 : 400)};
  line-height: 1;
  height: 2.3rem;
  display: inline-flex;
  align-items: center;
  color: var(--text-heading);
`;

const CategoryChip = styled.span`
  font-size: 0.64rem;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  padding: 0.16rem 0.48rem;
  border-radius: 999px;
  background: var(--bg-hover);
  color: var(--text-secondary);
  border: 1px solid var(--border-subtle);
  white-space: nowrap;
`;

const FontName = styled.span<{
  $fontFamily: string;
  $scale?: number;
  $bold: boolean;
  $italic: boolean;
}>`
  font-family: ${(p) => p.$fontFamily};
  font-size: ${(p) => (p.$scale ? `${(1.02 * p.$scale).toFixed(2)}rem` : '0.96rem')};
  font-style: ${(p) => (p.$italic ? 'italic' : 'normal')};
  font-weight: ${(p) => (p.$bold ? 700 : 400)};
  line-height: 1.3;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
`;

const FontTagline = styled.span`
  font-size: 0.74rem;
  line-height: 1.35;
  color: var(--text-secondary);
`;

const CheckSlot = styled.span`
  width: 20px;
  height: 20px;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
`;

const CheckBadge = styled.span`
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: var(--accent-blue);
  color: #ffffff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  animation: ${checkPop} 0.2s cubic-bezier(0.34, 1.56, 0.64, 1) forwards;

  svg {
    width: 12px;
    height: 12px;
  }

  @media (prefers-reduced-motion: reduce) {
    animation: none;
  }
`;

const Spinner = styled.span`
  display: inline-block;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  border: 2px solid rgba(255, 255, 255, 0.35);
  border-top-color: #ffffff;
  animation: ${spin} 0.75s linear infinite;

  @media (prefers-reduced-motion: reduce) {
    animation: none;
  }
`;

export function AppearanceTab({ admin }: AppearanceTabProps) {
  const { apiUrl, apiHeaders, roomId } = admin;
  const [savedFont, setSavedFont] = useState<ChatFontId>(DEFAULT_CHAT_FONT_ID);
  const [savedBold, setSavedBold] = useState(false);
  const [savedItalic, setSavedItalic] = useState(false);
  const [selectedFont, setSelectedFont] = useState<ChatFontId>(DEFAULT_CHAT_FONT_ID);
  const [selectedBold, setSelectedBold] = useState(false);
  const [selectedItalic, setSelectedItalic] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [successMsg, setSuccessMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const abortRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);
  const saveSeqRef = useRef(0);
  const apiHeadersRef = useRef(apiHeaders);
  apiHeadersRef.current = apiHeaders;

  // Lazily load optional preview fonts only when this tab is actually opened
  useEffect(() => {
    ensureAllChatFontPreviewsLoaded();
  }, []);

  const loadRoomFont = useCallback(async () => {
    const seq = ++seqRef.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setIsLoading(true);
    setErrorMsg('');
    try {
      const res = await fetch(`${apiUrl}/api/admin/room-font`, {
        headers: apiHeadersRef.current(),
        signal: controller.signal,
      });
      if (seq !== seqRef.current) return;
      if (!res.ok) {
        throw new Error(`Failed to load font setting (${res.status}).`);
      }
      const data = await res.json();
      if (seq !== seqRef.current) return;
      const safeId = sanitizeChatFontId(data?.chatFont);
      const safeBold = sanitizeChatFontBoolean(data?.chatFontBold);
      const safeItalic = sanitizeChatFontBoolean(data?.chatFontItalic);
      setSavedFont(safeId);
      setSavedBold(safeBold);
      setSavedItalic(safeItalic);
      setSelectedFont(safeId);
      setSelectedBold(safeBold);
      setSelectedItalic(safeItalic);
    } catch (err: any) {
      if (err?.name === 'AbortError' || seq !== seqRef.current) return;
      setErrorMsg('Could not load the current room font. Please try again.');
    } finally {
      if (seq === seqRef.current) setIsLoading(false);
    }
  }, [apiUrl]);

  useEffect(() => {
    saveSeqRef.current += 1;
    setSuccessMsg('');
    setErrorMsg('');
    setIsSaving(false);
    void loadRoomFont();
    return () => {
      saveSeqRef.current += 1;
      abortRef.current?.abort();
    };
  }, [roomId, loadRoomFont]);

  const handleSave = async (
    fontToSave: ChatFontId = selectedFont,
    boldToSave: boolean = selectedBold,
    italicToSave: boolean = selectedItalic
  ) => {
    if (isSaving) return;
    const saveSeq = ++saveSeqRef.current;
    setIsSaving(true);
    setSuccessMsg('');
    setErrorMsg('');
    try {
      const res = await fetch(`${apiUrl}/api/admin/room-font`, {
        method: 'PUT',
        headers: apiHeadersRef.current(),
        body: JSON.stringify({
          chatFont: fontToSave,
          chatFontBold: boldToSave,
          chatFontItalic: italicToSave,
        }),
      });
      if (saveSeq !== saveSeqRef.current) return;
      const data = await res.json().catch(() => ({}));
      if (saveSeq !== saveSeqRef.current) return;
      if (!res.ok) {
        throw new Error(typeof data?.error === 'string' ? data.error : 'Failed to update room font.');
      }
      const confirmedFont = sanitizeChatFontId(data?.chatFont ?? fontToSave);
      const confirmedBold =
        typeof data?.chatFontBold === 'boolean'
          ? sanitizeChatFontBoolean(data.chatFontBold)
          : boldToSave;
      const confirmedItalic =
        typeof data?.chatFontItalic === 'boolean'
          ? sanitizeChatFontBoolean(data.chatFontItalic)
          : italicToSave;
      setSavedFont(confirmedFont);
      setSavedBold(confirmedBold);
      setSavedItalic(confirmedItalic);
      setSelectedFont(confirmedFont);
      setSelectedBold(confirmedBold);
      setSelectedItalic(confirmedItalic);
      const opt = resolveChatFont(confirmedFont);
      const desc = formatChatFontStyleLabel(opt.label, confirmedBold, confirmedItalic);
      setSuccessMsg(`Room font updated to "${desc}". Active users will see it instantly.`);
    } catch (err: any) {
      if (saveSeq !== saveSeqRef.current) return;
      setErrorMsg(err?.message || 'Failed to update room font.');
    } finally {
      if (saveSeq === saveSeqRef.current) {
        setIsSaving(false);
      }
    }
  };

  const handleCardKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      nextIdx = (idx + 1) % CHAT_FONT_OPTIONS.length;
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      nextIdx = (idx - 1 + CHAT_FONT_OPTIONS.length) % CHAT_FONT_OPTIONS.length;
    }
    if (nextIdx !== null) {
      e.preventDefault();
      setSelectedFont(CHAT_FONT_OPTIONS[nextIdx].id);
      const nextBtn = e.currentTarget.parentElement?.children[nextIdx] as HTMLElement | undefined;
      nextBtn?.focus();
    }
  };

  const activeOption: ChatFontOption = resolveChatFont(selectedFont);
  const savedOption: ChatFontOption = resolveChatFont(savedFont);
  const activeStyleLabel = formatChatFontStyleLabel(activeOption.label, selectedBold, selectedItalic);
  const savedStyleLabel = formatChatFontStyleLabel(savedOption.label, savedBold, savedItalic);
  const isDirty =
    selectedFont !== savedFont ||
    selectedBold !== savedBold ||
    selectedItalic !== savedItalic;
  const isNonDefaultSaved =
    savedFont !== DEFAULT_CHAT_FONT_ID || savedBold || savedItalic;

  return (
    <ScrollContainer>
      <AppearanceShell>
        <SettingsCard>
          <SettingsCardHeader>
            <SettingsTitleGroup>
              <SettingsIconBadge>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="4 7 4 4 20 4 20 7" />
                  <line x1="9" y1="20" x2="15" y2="20" />
                  <line x1="12" y1="4" x2="12" y2="20" />
                </svg>
              </SettingsIconBadge>
              <div>
                <h3>Chat Font</h3>
                <p>
                  Choose the message &amp; composer font and style for <strong>{roomId}</strong>. Only the selected font is loaded for visitors so the app stays fast and lightweight.
                </p>
              </div>
            </SettingsTitleGroup>
            <SettingsStatusPill $tone={isDirty ? 'info' : 'public'}>
              {isDirty ? 'Unsaved change' : `Active: ${savedStyleLabel}`}
            </SettingsStatusPill>
          </SettingsCardHeader>

          {(errorMsg || successMsg) && (
            <SettingsInlineAlert $variant={errorMsg ? 'error' : 'success'} role={errorMsg ? 'alert' : 'status'}>
              <SettingsAlertBody>
                {errorMsg ? (
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <circle cx="12" cy="12" r="10" />
                    <line x1="12" y1="8" x2="12" y2="12" />
                    <line x1="12" y1="16" x2="12.01" y2="16" />
                  </svg>
                ) : (
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
                    <polyline points="22 4 12 14.01 9 11.01" />
                  </svg>
                )}
                <span>{errorMsg || successMsg}</span>
              </SettingsAlertBody>
              <SettingsAlertClose
                type="button"
                onClick={() => {
                  setErrorMsg('');
                  setSuccessMsg('');
                }}
                aria-label="Dismiss notification"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </SettingsAlertClose>
            </SettingsInlineAlert>
          )}

          <SplitLayout>
            <SelectorColumn>
              <FontGrid role="radiogroup" aria-label="Chat font options">
                {CHAT_FONT_OPTIONS.map((opt, idx) => {
                  const selected = selectedFont === opt.id;
                  return (
                    <FontCard
                      key={opt.id}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      $selected={selected}
                      $index={idx}
                      disabled={isLoading || isSaving}
                      onClick={() => {
                        setSelectedFont(opt.id);
                        setSuccessMsg('');
                        setErrorMsg('');
                      }}
                      onKeyDown={(e) => handleCardKeyDown(e, idx)}
                    >
                      <FontCardTop>
                        <FontSpecimen
                          $fontFamily={opt.fontFamily}
                          $scale={opt.opticalScale}
                          $bold={selectedBold}
                          $italic={selectedItalic}
                        >
                          {opt.specimen}
                        </FontSpecimen>
                        <FontCardMeta>
                          <CategoryChip>{opt.category}</CategoryChip>
                          <CheckSlot aria-hidden="true">
                            {selected && (
                              <CheckBadge>
                                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                                  <polyline points="20 6 9 17 4 12" />
                                </svg>
                              </CheckBadge>
                            )}
                          </CheckSlot>
                        </FontCardMeta>
                      </FontCardTop>
                      <FontName
                        $fontFamily={opt.fontFamily}
                        $scale={opt.opticalScale}
                        $bold={selectedBold}
                        $italic={selectedItalic}
                      >
                        {opt.label}
                      </FontName>
                      <FontTagline>{opt.tagline}</FontTagline>
                    </FontCard>
                  );
                })}
              </FontGrid>

              <StyleSection aria-label="Font style options">
                <StyleSectionHeader>
                  <StyleSectionLabel>Text Style</StyleSectionLabel>
                  <StyleSummaryHint>
                    {selectedBold && selectedItalic
                      ? 'Bold + Italic'
                      : selectedBold
                      ? 'Bold'
                      : selectedItalic
                      ? 'Italic'
                      : 'Regular'}
                  </StyleSummaryHint>
                </StyleSectionHeader>
                <StyleToggleGrid>
                  <StyleToggleButton
                    type="button"
                    role="switch"
                    aria-checked={selectedBold}
                    aria-label="Bold text style"
                    $active={selectedBold}
                    disabled={isLoading || isSaving}
                    onClick={() => {
                      setSelectedBold((prev) => !prev);
                      setSuccessMsg('');
                      setErrorMsg('');
                    }}
                  >
                    <StyleButtonLeft>
                      <StyleGlyphBadge $active={selectedBold} $glyph="B" aria-hidden="true">
                        B
                      </StyleGlyphBadge>
                      <StyleMeta>
                        <strong>Bold</strong>
                        <small>Heavier, stronger strokes</small>
                      </StyleMeta>
                    </StyleButtonLeft>
                    <SwitchTrack $active={selectedBold} aria-hidden="true" />
                  </StyleToggleButton>

                  <StyleToggleButton
                    type="button"
                    role="switch"
                    aria-checked={selectedItalic}
                    aria-label="Italic text style"
                    $active={selectedItalic}
                    disabled={isLoading || isSaving}
                    onClick={() => {
                      setSelectedItalic((prev) => !prev);
                      setSuccessMsg('');
                      setErrorMsg('');
                    }}
                  >
                    <StyleButtonLeft>
                      <StyleGlyphBadge $active={selectedItalic} $glyph="I" aria-hidden="true">
                        I
                      </StyleGlyphBadge>
                      <StyleMeta>
                        <strong>Italic</strong>
                        <small>Slanted to the right</small>
                      </StyleMeta>
                    </StyleButtonLeft>
                    <SwitchTrack $active={selectedItalic} aria-hidden="true" />
                  </StyleToggleButton>
                </StyleToggleGrid>
              </StyleSection>

              <SettingsActionRow>
                <SettingsPrimaryButton
                  type="button"
                  disabled={isLoading || isSaving || !isDirty}
                  onClick={() => void handleSave(selectedFont, selectedBold, selectedItalic)}
                >
                  {isSaving ? (
                    <>
                      <Spinner aria-hidden="true" />
                      <span>Saving...</span>
                    </>
                  ) : (
                    <span>Save Font</span>
                  )}
                </SettingsPrimaryButton>

                {isNonDefaultSaved && (
                  <SettingsDangerOutlineButton
                    type="button"
                    disabled={isLoading || isSaving}
                    onClick={() => void handleSave(DEFAULT_CHAT_FONT_ID, false, false)}
                  >
                    Reset to Default
                  </SettingsDangerOutlineButton>
                )}
              </SettingsActionRow>
            </SelectorColumn>

            <PreviewColumn>
              <LivePreviewBox aria-label="Live font preview">
                <PreviewHeader>
                  <span>Live Preview · {activeStyleLabel}</span>
                  <span>{activeOption.category}</span>
                </PreviewHeader>
                <PreviewMessages>
                  <PreviewBubbleRow>
                    <PreviewSender>Alex</PreviewSender>
                    <PreviewBubble
                      $fontFamily={activeOption.fontFamily}
                      $scale={activeOption.opticalScale}
                      $bold={selectedBold}
                      $italic={selectedItalic}
                    >
                      Hey! How does this font feel for everyday chatting?{' '}
                      <span className="emoji-inline">✨</span>
                      <PreviewTimestamp>09:41 PM</PreviewTimestamp>
                    </PreviewBubble>
                  </PreviewBubbleRow>
                  <PreviewBubbleRow $own>
                    <PreviewBubble
                      $own
                      $fontFamily={activeOption.fontFamily}
                      $scale={activeOption.opticalScale}
                      $bold={selectedBold}
                      $italic={selectedItalic}
                    >
                      Looks crisp in every language — مرحبا · नमस्ते · 안녕하세요!
                      <PreviewTimestamp $own>09:42 PM</PreviewTimestamp>
                    </PreviewBubble>
                  </PreviewBubbleRow>
                </PreviewMessages>
                <PreviewComposer aria-hidden="true">
                  <PreviewInputMock
                    $fontFamily={activeOption.fontFamily}
                    $scale={activeOption.opticalScale}
                    $bold={selectedBold}
                    $italic={selectedItalic}
                  >
                    Type your message...
                  </PreviewInputMock>
                  <PreviewSendDot>
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                      <line x1="22" y1="2" x2="11" y2="13" />
                      <polygon points="22 2 15 22 11 13 2 9 22 2" />
                    </svg>
                  </PreviewSendDot>
                </PreviewComposer>
              </LivePreviewBox>
            </PreviewColumn>
          </SplitLayout>
        </SettingsCard>
      </AppearanceShell>
    </ScrollContainer>
  );
}
