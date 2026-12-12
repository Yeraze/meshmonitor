/** The kit's switch with its own name, for a list row with no SettingRow around it (Task 6.4). */
import kit from '../settings/kit/kit.module.css';
import styles from './Server.module.css';

export default function RowSwitch({ label, checked, onChange, disabled, describedBy }: {
  label: string;
  checked: boolean;
  onChange(v: boolean): void;
  disabled?: boolean;
  /** The id of visible text that says what the switch does. */
  describedBy?: string;
}) {
  return (
    <input
      type="checkbox"
      role="switch"
      className={`${kit.switch} ${styles.rowSwitch}`}
      aria-label={label}
      aria-describedby={describedBy}
      checked={checked}
      disabled={disabled}
      onChange={(e) => onChange(e.target.checked)}
    />
  );
}
