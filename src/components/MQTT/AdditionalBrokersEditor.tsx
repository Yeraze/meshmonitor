/**
 * Extra upstream brokers of a lookup-only mqtt_bridge (#6800 Phase 2B).
 * Shared by the Classic bridge Configuration page and the Workspace bridge
 * category, so both edit the same rows the same way.
 */
import { useTranslation } from 'react-i18next';
import { UiIcon } from '../icons';
import { PasswordField } from '../shared/config/PasswordField';
import {
  MAX_ADDITIONAL_UPSTREAMS,
  emptyUpstreamRow,
  type BridgeUpstreamStrings,
} from './mqttBridgeConfig';
import type { AdditionalUpstreamStatus } from './useMqttBridgeConfig';
import styles from './AdditionalBrokersEditor.module.css';

interface AdditionalBrokersEditorProps {
  rows: BridgeUpstreamStrings[];
  onChange: (rows: BridgeUpstreamStrings[]) => void;
  disabled?: boolean;
  /** Live per-broker state from the source status, matched by position. */
  statuses?: AdditionalUpstreamStatus[];
  /** Hide the built-in title (a host that labels the block itself). */
  hideTitle?: boolean;
  /** Class for the text inputs, so each surface matches its own fields. */
  inputClassName?: string;
}

function statusKey(s: AdditionalUpstreamStatus): { key: string; fallback: string; tone: 'ok' | 'bad' } {
  if (s.authStopped) return { key: 'mqtt_bridge_config.additional_brokers_status_auth', fallback: 'Login refused', tone: 'bad' };
  if (s.evictionStopped) return { key: 'mqtt_bridge_config.additional_brokers_status_evicted', fallback: 'Stopped: evicted', tone: 'bad' };
  return s.connected
    ? { key: 'mqtt_bridge_config.additional_brokers_status_connected', fallback: 'Connected', tone: 'ok' }
    : { key: 'mqtt_bridge_config.additional_brokers_status_disconnected', fallback: 'Disconnected', tone: 'bad' };
}

export function AdditionalBrokersEditor({
  rows,
  onChange,
  disabled = false,
  statuses = [],
  hideTitle = false,
  inputClassName = 'dashboard-form-input',
}: AdditionalBrokersEditorProps) {
  const { t } = useTranslation();
  const update = (i: number, next: Partial<BridgeUpstreamStrings>) =>
    onChange(rows.map((r, j) => (j === i ? { ...r, ...next } : r)));
  const atMax = rows.length >= MAX_ADDITIONAL_UPSTREAMS;

  return (
    <div className={styles.list} data-testid="additional-brokers">
      {!hideTitle && (
        <span className={styles.title}>{t('mqtt_bridge_config.additional_brokers', 'Additional brokers')}</span>
      )}
      <span className={styles.help}>
        {t(
          'mqtt_bridge_config.additional_brokers_help',
          'Listen to up to {{max}} more brokers. All brokers share the topics above, and a packet that arrives from more than one broker is stored once.',
          { max: MAX_ADDITIONAL_UPSTREAMS },
        )}
      </span>
      {rows.map((row, i) => {
        const status = statuses.find((s) => s.index === i);
        const state = status ? statusKey(status) : null;
        const n = i + 1;
        return (
          <div key={i} className={styles.entry}>
            <div className={styles.entryHead}>
              <span className={styles.entryTitle}>
                {t('mqtt_bridge_config.additional_brokers_entry', 'Broker {{n}}', { n })}
              </span>
              {state && (
                <span className={state.tone === 'ok' ? styles.statusOk : styles.statusBad}>
                  {t(state.key, state.fallback)}
                </span>
              )}
              <button
                type="button"
                className={styles.iconButton}
                disabled={disabled}
                aria-label={t('mqtt_bridge_config.additional_brokers_remove', 'Remove broker {{n}}', { n })}
                title={t('mqtt_bridge_config.additional_brokers_remove', 'Remove broker {{n}}', { n })}
                onClick={() => onChange(rows.filter((_, j) => j !== i))}
              >
                <UiIcon name="delete" size={14} />
              </button>
            </div>
            <div className={styles.fields}>
              <input
                className={inputClassName}
                aria-label={t('mqtt_bridge_config.additional_brokers_url', 'Broker {{n}} URL', { n })}
                placeholder="mqtts://mqtt.example.org:8883"
                value={row.url}
                disabled={disabled}
                onChange={(e) => update(i, { url: e.target.value })}
              />
              <input
                className={inputClassName}
                aria-label={t('mqtt_bridge_config.additional_brokers_username', 'Broker {{n}} username', { n })}
                placeholder={t('source.form.mqtt_username', 'Username')}
                value={row.username}
                disabled={disabled}
                onChange={(e) => update(i, { username: e.target.value })}
              />
              <PasswordField
                noAutofill
                className={inputClassName}
                aria-label={t('mqtt_bridge_config.additional_brokers_password', 'Broker {{n}} password', { n })}
                placeholder="••••••••"
                value={row.password}
                disabled={disabled}
                onChange={(e) => update(i, { password: e.target.value })}
              />
              <input
                className={inputClassName}
                aria-label={t('mqtt_bridge_config.additional_brokers_client_id', 'Broker {{n}} Client ID (optional)', { n })}
                placeholder={t('mqtt_bridge_config.additional_brokers_client_id_placeholder', 'Client ID (optional, !xxxxxxxx)')}
                value={row.clientId}
                disabled={disabled}
                onChange={(e) => update(i, { clientId: e.target.value })}
              />
            </div>
          </div>
        );
      })}
      {rows.length > 0 && (
        <span className={styles.help}>
          {t('mqtt_bridge_config.password_help', 'Leave blank to keep the stored password.')}
        </span>
      )}
      <button
        type="button"
        className={styles.addButton}
        disabled={disabled || atMax}
        onClick={() => onChange([...rows, emptyUpstreamRow()])}
      >
        <UiIcon name="plus" size={12} />
        {t('mqtt_bridge_config.additional_brokers_add', 'Add broker')}
      </button>
      {atMax && (
        <span className={styles.help}>
          {t('mqtt_bridge_config.additional_brokers_max', 'At most {{max}} additional brokers.', { max: MAX_ADDITIONAL_UPSTREAMS })}
        </span>
      )}
    </div>
  );
}
