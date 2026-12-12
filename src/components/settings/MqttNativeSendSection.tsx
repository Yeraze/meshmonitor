import React from 'react';
import { useTranslation } from 'react-i18next';
import { UiIcon } from '../icons';
import NumberInput from '../common/NumberInput';
import { useMqttNativeSendForm } from '../../hooks/useMqttNativeSendForm';
import styles from './MqttNativeSendSection.module.css';

interface MqttNativeSendSectionProps {
  /** App base URL (appBasename), as every other self-saving section takes it. */
  baseUrl: string;
  /** Source UUID of the MQTT broker/bridge source. */
  sourceId: string;
  /** Whether the current user may change it (`sources:write`). */
  canWrite: boolean;
}

/**
 * MQTT-native ("nodeless") send for one MQTT source (#4305): the per-source
 * opt-in (off by default) with its RF warning beside the toggle, the
 * source's generated node id, and the limits. Self-saving against
 * `/api/sources/:id/mqtt/native` through useMqttNativeSendForm (shared with
 * the Workspace page); the server clamps everything again.
 */
export const MqttNativeSendSection: React.FC<MqttNativeSendSectionProps> = ({ baseUrl, sourceId, canWrite }) => {
  const { t } = useTranslation();
  const form = useMqttNativeSendForm({ baseUrl, sourceId });
  const { status, draft, saving, readOnly } = form;

  if (!status || !draft) {
    return null;
  }

  const update = (key: 'longName' | 'shortName' | 'rootTopic') => (e: React.ChangeEvent<HTMLInputElement>) =>
    form.setText(key, e.target.value);
  const updateNumber = (key: 'hopLimit' | 'maxPerMinute' | 'maxPerHour') => (value: number) => form.setNumber(key, value);

  const disabled = !canWrite || saving;

  return (
    <div id="settings-mqtt-native-send" className="settings-section">
      <h3>{t('settings.mqtt_native.title', 'Send over MQTT (no radio)')}</h3>
      <div className={`setting-item ${styles.toggleRow}`}>
        <label className={styles.toggleLabel}>
          <input
            type="checkbox"
            checked={status.enabled}
            disabled={disabled || (readOnly && !status.enabled)}
            onChange={(e) => void form.setEnabled(e.target.checked)}
          />
          <span>{t('settings.mqtt_native.toggle', 'Let this source send messages over MQTT')}</span>
        </label>
        <p className={styles.warning}>
          <UiIcon name="alert" size={14} className={styles.warningIcon} />
          <span>
            {t(
              'settings.mqtt_native.warning',
              'Messages you send here go onto the radio mesh. Every gateway that downlinks the channel transmits each message on RF, and the mesh then repeats it up to the hop limit. One send can become many transmissions on a busy mesh.',
            )}
          </span>
        </p>
        {readOnly && (
          <p className="setting-description">
            {t('settings.mqtt_native.read_only', 'This source is subscribe-only, so it never publishes.')}
          </p>
        )}
        {status.identityBlocker && !status.identity && (
          <p className="setting-description">{status.identityBlocker}</p>
        )}
      </div>

      {status.identity && (
        <div className="setting-item">
          <span className={styles.fieldLabel}>{t('settings.mqtt_native.node_id', 'Node ID this source sends as')}</span>
          <code className={styles.nodeId}>{status.identity.nodeId}</code>
          <p className="setting-description">
            {t('settings.mqtt_native.names_now', 'Announced as "{{longName}}" ({{shortName}}).', {
              longName: status.identity.longName,
              shortName: status.identity.shortName,
            })}
          </p>
        </div>
      )}

      <div className={`setting-item ${styles.grid}`}>
        <label className={styles.field}>
          <span className={styles.fieldLabel}>{t('settings.mqtt_native.root_topic', 'MQTT root topic')}</span>
          <input
            type="text"
            value={draft.rootTopic}
            placeholder={status.rootTopicHint ?? 'msh/US'}
            disabled={disabled}
            onChange={update('rootTopic')}
          />
        </label>
        <label className={styles.field}>
          <span className={styles.fieldLabel}>{t('settings.mqtt_native.long_name', 'Long name')}</span>
          <input type="text" value={draft.longName} disabled={disabled} onChange={update('longName')} />
        </label>
        <label className={styles.field}>
          <span className={styles.fieldLabel}>{t('settings.mqtt_native.short_name', 'Short name')}</span>
          <input type="text" value={draft.shortName} disabled={disabled} onChange={update('shortName')} />
        </label>
        <label className={styles.field}>
          <span className={styles.fieldLabel}>{t('settings.mqtt_native.hop_limit', 'Hop limit (0-7)')}</span>
          <NumberInput integer min={0} max={status.limits.maxHopLimit} value={draft.hopLimit} disabled={disabled} onChange={updateNumber('hopLimit')} />
        </label>
        <label className={styles.field}>
          <span className={styles.fieldLabel}>
            {t('settings.mqtt_native.max_per_minute', 'Messages per minute (max {{max}})', { max: status.limits.hardMaxPerMinute })}
          </span>
          <NumberInput integer min={1} max={status.limits.hardMaxPerMinute} value={draft.maxPerMinute} disabled={disabled} onChange={updateNumber('maxPerMinute')} />
        </label>
        <label className={styles.field}>
          <span className={styles.fieldLabel}>
            {t('settings.mqtt_native.max_per_hour', 'Messages per hour (max {{max}})', { max: status.limits.hardMaxPerHour })}
          </span>
          <NumberInput integer min={1} max={status.limits.hardMaxPerHour} value={draft.maxPerHour} disabled={disabled} onChange={updateNumber('maxPerHour')} />
        </label>
      </div>
      <p className="setting-description">
        {t(
          'settings.mqtt_native.limits_note',
          'Each source may send at most 6 messages a minute and 60 an hour; you can set lower limits. It also announces its node info once when turned on, then every 3 hours. Automations cannot send this way.',
        )}
      </p>
      {canWrite && (
        <button type="button" className="save-button" disabled={saving} onClick={() => void form.saveSettings()}>
          {t('settings.mqtt_native.save', 'Save')}
        </button>
      )}
    </div>
  );
};

export default MqttNativeSendSection;
