/** A node's MAC address with a copy button (#6942). Callers hide it when `isBlankMacAddr`. */
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { copyTextToClipboard } from '../../utils/clipboard';
import { formatMacAddr } from '../../utils/nodeFieldBlanks';
import { UiIcon } from '../icons';
import styles from './MacAddress.module.css';

const COPIED_MS = 2000;

export function MacAddress({ value }: { value: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const mac = formatMacAddr(value);
  const label = copied ? t('common.copied_to_clipboard') : t('common.copy_to_clipboard');
  const copy = async () => {
    if (!(await copyTextToClipboard(mac))) return;
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), COPIED_MS);
  };

  return (
    <span className={styles.mac}>
      <span className={styles.value} title={t('node_details.mac_address_hint')}>{mac}</span>
      <button type="button" className={styles.copy} onClick={() => void copy()} title={label} aria-label={label}>
        <UiIcon name={copied ? 'check' : 'copy'} size={14} />
      </button>
    </span>
  );
}
