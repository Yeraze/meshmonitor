import React, { useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { getUtf8ByteLength } from '../../../utils/text';
import styles from './AutomationMessageField.module.css';

export interface AutomationMessageFieldProps {
  id: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  /** Byte cap for one message on this protocol and target. */
  maxBytes: number;
  /**
   * The text to count: the template with its tokens expanded to sample or
   * worst-case values, since tokens expand at send time. Defaults to `value`.
   */
  countText?: string;
  /** Short note after the count saying how tokens were counted. */
  countNote?: string;
  /** Lets the caller insert tokens at the caret. */
  textareaRef?: React.RefObject<HTMLTextAreaElement | null>;
}

/**
 * Full-width, auto-growing message textarea with a live UTF-8 byte counter
 * (#6702). Used by the Meshtastic and MeshCore Auto Welcome sections.
 */
export const AutomationMessageField: React.FC<AutomationMessageFieldProps> = ({
  id,
  value,
  onChange,
  disabled,
  maxBytes,
  countText,
  countNote,
  textareaRef,
}) => {
  const { t } = useTranslation();
  const ownRef = useRef<HTMLTextAreaElement | null>(null);
  const ref = textareaRef ?? ownRef;

  // Grow with the text; the user can still drag it taller.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 4}px`;
  }, [value, ref]);

  const bytes = getUtf8ByteLength(countText ?? value);
  const over = bytes > maxBytes;
  const near = !over && bytes >= maxBytes * 0.9;
  const counterClass = over ? styles.over : near ? styles.near : '';

  return (
    <div className={styles.field}>
      <textarea
        id={id}
        ref={ref}
        className={`setting-input ${styles.input}`}
        rows={3}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
      />
      <span className={`${styles.counter} ${counterClass}`} aria-live="polite">
        {t('automation.message_bytes', '{{bytes}} / {{max}} bytes', { bytes, max: maxBytes })}
        {countNote ? ` (${countNote})` : ''}
        {over && (
          <>
            {' — '}
            {t('automation.message_bytes_over', 'too long: the end will be cut off')}
          </>
        )}
      </span>
    </div>
  );
};
