/**
 * Custom start/end date picker for the telemetry graphs (#6829). Sits next to
 * the range preset buttons on Node Details, Unified Telemetry and the
 * Workspace Overview. The server averages long windows, so any stored window
 * charts quickly.
 */
import { useId, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  earliestPickableDate,
  toDateInputValue,
  windowFromDateInputs,
  type TelemetryWindow,
} from '../../utils/telemetryCustomRange';
import styles from './TelemetryCustomRange.module.css';

interface TelemetryCustomRangeProps {
  /** The active custom window, or null when a preset is in use. */
  value: TelemetryWindow | null;
  onChange: (window: TelemetryWindow | null) => void;
  /** How far back data is kept, in days: the earliest date the picker offers. */
  maxDays: number;
  /** The host's preset-button class, so the toggle matches its neighbours. */
  buttonClassName?: string;
  /** Class the host uses for a pressed preset (default `active`). */
  activeClassName?: string;
}

export default function TelemetryCustomRange({
  value,
  onChange,
  maxDays,
  buttonClassName = '',
  activeClassName = 'active',
}: TelemetryCustomRangeProps) {
  const { t } = useTranslation();
  const id = useId();
  const [open, setOpen] = useState(false);
  const today = toDateInputValue(Date.now());
  const earliest = earliestPickableDate(maxDays);
  const [start, setStart] = useState(() => (value ? toDateInputValue(value.startMs) : toDateInputValue(Date.now() - 7 * 86_400_000)));
  const [end, setEnd] = useState(() => (value ? toDateInputValue(value.endMs) : today));
  const [invalid, setInvalid] = useState(false);

  const pressed = open || value !== null;

  const apply = (e: FormEvent) => {
    e.preventDefault();
    const w = windowFromDateInputs(start, end);
    if (!w) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setOpen(false);
    onChange(w);
  };

  const clear = () => {
    setInvalid(false);
    setOpen(false);
    onChange(null);
  };

  return (
    <div className={styles.wrap}>
      <button
        type="button"
        className={`${buttonClassName} ${pressed ? activeClassName : ''}`.trim()}
        aria-pressed={pressed}
        aria-expanded={open}
        aria-controls={`${id}-form`}
        onClick={() => setOpen((o) => !o)}
      >
        {t('telemetry.custom_range.button')}
      </button>
      {open && (
        <form id={`${id}-form`} className={styles.form} onSubmit={apply} aria-label={t('telemetry.custom_range.aria')}>
          <label className={styles.field}>
            <span>{t('telemetry.custom_range.start')}</span>
            <input
              type="date"
              className={styles.input}
              value={start}
              min={earliest}
              max={today}
              onChange={(e) => setStart(e.target.value)}
              required
            />
          </label>
          <label className={styles.field}>
            <span>{t('telemetry.custom_range.end')}</span>
            <input
              type="date"
              className={styles.input}
              value={end}
              min={earliest}
              max={today}
              onChange={(e) => setEnd(e.target.value)}
              required
            />
          </label>
          <button type="submit" className={styles.apply}>{t('telemetry.custom_range.apply')}</button>
          {value && (
            <button type="button" className={styles.clear} onClick={clear}>{t('telemetry.custom_range.clear')}</button>
          )}
          {invalid ? (
            <p className={styles.error} role="alert">{t('telemetry.custom_range.invalid')}</p>
          ) : (
            <p className={styles.hint}>{t('telemetry.custom_range.hint')}</p>
          )}
        </form>
      )}
    </div>
  );
}
