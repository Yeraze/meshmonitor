import React, { useState, useRef, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import type { MeshMessage } from '../../types/message';
import './EmojiPickerModal.css';
import { UiIcon } from '../icons';
import { HOP_COUNT_EMOJIS, HOP_EMOJI_MAX, MQTT_SOURCE_EMOJI } from '../../utils/hopEmoji';
import { isReactionEmoji } from '../../utils/meshcoreReactions';
import { addTapbackRecent, visibleTapbackRecents } from '../../utils/tapbackRecents';

/**
 * Tapback emoji type
 */
export interface TapbackEmoji {
  emoji: string;
  title: string;
}

/**
 * Default tapback emoji options - compatible with Meshtastic OLED displays
 */
export const DEFAULT_TAPBACK_EMOJIS: TapbackEmoji[] = [
  // Common reactions (compatible with Meshtastic OLED displays)
  { emoji: '👍', title: 'Thumbs up' },
  { emoji: '👎', title: 'Thumbs down' },
  { emoji: '❤️', title: 'Heart' },
  { emoji: '😂', title: 'Laugh' },
  { emoji: '😢', title: 'Cry' },
  { emoji: '😮', title: 'Wow' },
  { emoji: '😡', title: 'Angry' },
  { emoji: '🎉', title: 'Celebrate' },
  // Questions and alerts
  { emoji: '❓', title: 'Question' },
  { emoji: '❗', title: 'Exclamation' },
  { emoji: '‼️', title: 'Double exclamation' },
  // Hop count emojis (for ping/test responses) — glyphs come from the single
  // shared table so they can never drift from Auto-Acknowledge / automations.
  ...HOP_COUNT_EMOJIS.map((emoji, hops) => ({
    emoji,
    title: hops === 0 ? 'Direct (0 hops)' : hops === HOP_EMOJI_MAX ? '7+ hops' : `${hops} hop${hops === 1 ? '' : 's'}`,
  })),
  // #4594: the transport counterpart to the hop keycaps — appended here rather
  // than added to HOP_COUNT_EMOJIS, which is indexed BY hop count above.
  { emoji: MQTT_SOURCE_EMOJI, title: 'Received via MQTT' },
  // Fun emojis (OLED compatible)
  { emoji: '💩', title: 'Poop' },
  { emoji: '👋', title: 'Wave' },
  { emoji: '🤠', title: 'Cowboy' },
  { emoji: '🐭', title: 'Mouse' },
  { emoji: '😈', title: 'Devil' },
  // Weather (OLED compatible)
  { emoji: '☀️', title: 'Sunny' },
  { emoji: '☔', title: 'Rain' },
  { emoji: '☁️', title: 'Cloudy' },
  { emoji: '🌫️', title: 'Foggy' },
  // Additional useful reactions
  { emoji: '✅', title: 'Check' },
  { emoji: '❌', title: 'X' },
  { emoji: '🔥', title: 'Fire' },
  { emoji: '💯', title: '100' },
];

interface EmojiPickerModalProps<T> {
  message: T | null;
  onSelectEmoji: (emoji: string, message: T) => void;
  onClose: () => void;
  customEmojis?: TapbackEmoji[];
  /** When given, grid entries and custom input that fail it are not offered. */
  isEmojiAllowed?: (emoji: string) => boolean;
  /** Optional line under the title, e.g. which node the reaction sends from. */
  subtitle?: string;
}

export function EmojiPickerModal<T = MeshMessage>({
  message,
  onSelectEmoji,
  onClose,
  customEmojis,
  isEmojiAllowed,
  subtitle,
}: EmojiPickerModalProps<T>): React.ReactElement | null {
  const { t } = useTranslation();
  const [showCustomInput, setShowCustomInput] = useState(false);
  const [customEmoji, setCustomEmoji] = useState('');
  const customInputRef = useRef<HTMLInputElement>(null);

  // Focus input when custom input is shown
  useEffect(() => {
    if (showCustomInput && customInputRef.current) {
      customInputRef.current.focus();
    }
  }, [showCustomInput]);

  if (!message) return null;

  // Use custom emojis if provided, otherwise use defaults
  const baseEmojis = customEmojis && customEmojis.length > 0 ? customEmojis : DEFAULT_TAPBACK_EMOJIS;
  const emojis = isEmojiAllowed ? baseEmojis.filter(e => isEmojiAllowed(e.emoji)) : baseEmojis;
  const customTrimmed = customEmoji.trim();
  // #6855: a custom tapback must be one emoji on every protocol.
  const customOk = !!customTrimmed && (isEmojiAllowed ?? isReactionEmoji)(customTrimmed);
  const recents = visibleTapbackRecents(emojis.map(e => e.emoji), isEmojiAllowed ?? isReactionEmoji);

  const handleCustomSubmit = () => {
    const trimmed = customEmoji.trim();
    if (customOk) {
      addTapbackRecent(trimmed);
      onSelectEmoji(trimmed, message);
      onClose();
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleCustomSubmit();
    } else if (e.key === 'Escape') {
      setShowCustomInput(false);
      setCustomEmoji('');
    }
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="emoji-picker-modal" onClick={e => e.stopPropagation()}>
        <div className="emoji-picker-header">
          <h3>{t('emoji_picker.title', 'React with an emoji')}</h3>
          <button className="emoji-picker-close" onClick={onClose} title={t('common.close', 'Close')}>
            ×
          </button>
        </div>
        {subtitle && (
          <div className="emoji-picker-subtitle" style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)' }}>
            {subtitle}
          </div>
        )}
        {recents.length > 0 && (
          <>
            <div className="emoji-picker-recent-label">{t('emoji_picker.recent', 'Recent')}</div>
            <div className="emoji-picker-grid emoji-picker-recent" aria-label={t('emoji_picker.recent', 'Recent')}>
              {recents.map(emoji => (
                <button
                  key={emoji}
                  className="emoji-picker-item"
                  onClick={() => {
                    addTapbackRecent(emoji);
                    onSelectEmoji(emoji, message);
                    onClose();
                  }}
                  title={emoji}
                >
                  {emoji}
                </button>
              ))}
            </div>
          </>
        )}
        <div className="emoji-picker-grid">
          {emojis.map(({ emoji, title }) => (
            <button
              key={emoji}
              className="emoji-picker-item"
              onClick={() => {
                onSelectEmoji(emoji, message);
                onClose();
              }}
              title={title}
            >
              {emoji}
            </button>
          ))}
          {/* Custom emoji button */}
          <button
            className="emoji-picker-item emoji-picker-custom-btn"
            onClick={() => setShowCustomInput(!showCustomInput)}
            title={t('emoji_picker.custom', 'Custom emoji')}
          >
            <UiIcon name="edit" size={16} />
          </button>
        </div>
        {/* Custom emoji input section */}
        {showCustomInput && (
          <div className="emoji-picker-custom-input">
            <input
              ref={customInputRef}
              type="text"
              value={customEmoji}
              onChange={e => setCustomEmoji(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={t('emoji_picker.custom_placeholder', 'Type or paste emoji...')}
              maxLength={32}
            />
            <button
              onClick={handleCustomSubmit}
              disabled={!customOk}
              title={t('emoji_picker.send_custom', 'Send')}
            >
              {t('common.send', 'Send')}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
