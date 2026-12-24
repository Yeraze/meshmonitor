import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useUserPreferences } from '../../workspace/prefs/useUserPreferences';
import { QUICK_MESSAGE_CHIPS, QUICK_MESSAGES_KEY, parseQuickMessages } from '../../utils/quickMessages';
import styles from './QuickMessages.module.css';

interface QuickMessageChipsProps {
  disabled: boolean;
  onPick: (text: string) => void;
}

/**
 * The user's first few quick messages, one tap each, on their own row above
 * the compose box (#6930). A tap fills the box; it never sends. Renders
 * nothing until the user has saved a template.
 */
const QuickMessageChips: React.FC<QuickMessageChipsProps> = ({ disabled, onPick }) => {
  const { t } = useTranslation();
  const { prefs } = useUserPreferences();
  const stored = prefs[QUICK_MESSAGES_KEY];
  const chips = useMemo(() => parseQuickMessages(stored).slice(0, QUICK_MESSAGE_CHIPS), [stored]);
  if (chips.length === 0) return null;
  return (
    <div className={styles.chips} role="group" aria-label={t('messages.quick_messages', 'Quick messages')}>
      {chips.map((m, i) => (
        <button key={i} type="button" className={styles.chip} title={m.text} disabled={disabled} onClick={() => onPick(m.text)}>
          {m.label || m.text}
        </button>
      ))}
    </div>
  );
};

export default QuickMessageChips;
