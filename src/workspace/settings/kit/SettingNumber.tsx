/**
 * A number setting on today's NumberInput, so a blank or out-of-range value
 * never reaches the parent and marks the enclosing NumberInputScope invalid
 * (#5649). On phone it is a stepper: − field +, clamped to the range.
 */
import { useTranslation } from 'react-i18next';
import { UiIcon } from '../../../components/icons';
import { NumberInput } from '../../../components/common/NumberInput';
import { useIsPhone } from '../../shell/useIsPhone';
import { useReadOnly, useSettingRow } from './useFieldRegistry';
import styles from './kit.module.css';

interface SettingNumberBaseProps {
  min?: number;
  max?: number;
  step?: number;
  readOnly?: boolean;
  /** Values outside min–max that are still valid (today's hop limit 0). */
  alsoValid?: readonly number[];
  zeroHint?: string;
  /** The − field + stepper on desktop too (a small count, as board 8-07's hop limit). */
  stepper?: boolean;
  placeholder?: string;
}

interface RequiredSettingNumberProps extends SettingNumberBaseProps {
  allowEmpty?: false;
  value: number;
  onChange(value: number): void;
}

interface OptionalSettingNumberProps extends SettingNumberBaseProps {
  /** Blank is a legal value, given to the parent as `null`. Never a stepper: − and + have no blank. */
  allowEmpty: true;
  value: number | null;
  onChange(value: number | null): void;
}

export type SettingNumberProps = RequiredSettingNumberProps | OptionalSettingNumberProps;

export default function SettingNumber(props: SettingNumberProps) {
  const { min, max, step = 1, readOnly, alsoValid, zeroHint, stepper, placeholder } = props;
  const { t } = useTranslation();
  const row = useSettingRow();
  const off = useReadOnly(readOnly);
  const isPhone = useIsPhone();
  const shared = {
    className: styles.number,
    id: row?.inputId,
    'aria-describedby': row?.helpId,
    min,
    max,
    step,
    integer: Number.isInteger(step),
    alsoValid,
    zeroHint,
    placeholder,
    disabled: off,
  };
  if (props.allowEmpty) return <NumberInput {...shared} allowEmpty value={props.value} onChange={props.onChange} />;
  const { value, onChange } = props;
  const field = <NumberInput {...shared} value={value} onChange={onChange} />;
  if (!isPhone && !stepper) return field;
  // Rounded to the step's places, so 0.1 + 0.2 steps to 0.3, not 0.30000000000000004.
  const [mantissa, exponent] = step.toExponential().split('e');
  const places = Math.max(0, (mantissa.split('.')[1]?.length ?? 0) - Number(exponent));
  const clamp = (n: number) => Math.min(max ?? Infinity, Math.max(min ?? -Infinity, Number(n.toFixed(places))));
  return (
    <span className={styles.stepper}>
      <button
        type="button"
        className={styles.step}
        aria-label={t('workspace.settings.decrease')}
        disabled={off || (min !== undefined && value <= min)}
        onClick={() => onChange(clamp(value - step))}
      >
        <UiIcon name="minus" size={18} />
      </button>
      {field}
      <button
        type="button"
        className={styles.step}
        aria-label={t('workspace.settings.increase')}
        disabled={off || (max !== undefined && value >= max)}
        onClick={() => onChange(clamp(value + step))}
      >
        <UiIcon name="plus" size={18} />
      </button>
    </span>
  );
}
