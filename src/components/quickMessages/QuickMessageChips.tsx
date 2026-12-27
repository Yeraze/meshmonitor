import React from 'react';
import { useTranslation } from 'react-i18next';
import { QUICK_MESSAGE_CHIPS } from '../../utils/quickMessages';
import { useQuickMessages } from './useQuickMessages';
import styles from './QuickMessages.module.css';

interface QuickMessageChipsProps {
  /** Display name of the channel; undefined in a direct message or room. */
  channel?: string;
  disabled: boolean;
  onPick: (text: string) => void;
}

/**
 * The user's first few quick messages (or their most used, #6955), one tap each, on their own row above
 * the compose box (#6930). A tap fills the box; it never sends. Renders
 * nothing until the user has saved a template.
 */
const QuickMessageChips: React.FC<QuickMessageChipsProps> = ({ channel, disabled, onPick }) => {
  const { t } = useTranslation();
  const { shown, countPick } = useQuickMessages(channel);
  const chips = shown.slice(0, QUICK_MESSAGE_CHIPS);
  if (chips.length === 0) return null;
  return (
    <div className={styles.chips} role="group" aria-label={t('messages.quick_messages', 'Quick messages')}>
      {chips.map((m, i) => (
        <button key={i} type="button" className={styles.chip} title={m.text} disabled={disabled} onClick={() => { onPick(m.text); countPick(m.text); }}>
          {m.label || m.text}
        </button>
      ))}
    </div>
  );
};

export default QuickMessageChips;
