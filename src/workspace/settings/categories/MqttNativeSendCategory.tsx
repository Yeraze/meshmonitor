/**
 * In MeshMonitor › Send over MQTT (no radio) (#4305): a broker or bridge
 * source's opt-in, generated node id, names, root topic and limits, in
 * Workspace rows. It loads and saves through Classic's
 * `/api/sources/:id/mqtt/native` route with the form Classic's
 * MqttNativeSendSection uses (useMqttNativeSendForm); changing it needs
 * `sources` write (the category's read-only gate). Saving never sends: the
 * NodeInfo announce is timed from the database, so a save only runs its due
 * check. Turning it on carries a typed root topic, which the server needs.
 * Unsaved edits ask before a link or Back leaves the page (the leave guard;
 * a broker or bridge has no radio frame to hold one, so the page mounts its
 * own, as Reticulum's identity page does); Discard puts the saved values back.
 */
import { useTranslation } from 'react-i18next';
import { useMqttNativeSendForm } from '../../../hooks/useMqttNativeSendForm';
import { appBasename } from '../../../init';
import SettingGroup from '../kit/SettingGroup';
import SettingNumber from '../kit/SettingNumber';
import SettingRow from '../kit/SettingRow';
import SettingText from '../kit/SettingText';
import SettingToggle from '../kit/SettingToggle';
import { useReadOnly } from '../kit/useFieldRegistry';
import type { CategoryProps } from '../categories';
import LeaveGuard from '../LeaveGuard';
import StateView from '../../patterns/StateView';
import { Warn } from './RowParts';
import pages from './SettingsPages.module.css';

export default function MqttNativeSendCategory({ sourceId }: CategoryProps) {
  const { t } = useTranslation();
  const form = useMqttNativeSendForm({ baseUrl: appBasename, sourceId });
  // The category's gate (no sources:write): every row is view only and there is no Save.
  const viewOnly = useReadOnly();
  const { status, draft, saving } = form;
  // Each draft field against its saved value, with today's label.
  const fields = [
    ['rootTopic', 'settings.mqtt_native.root_topic'],
    ['longName', 'settings.mqtt_native.long_name'],
    ['shortName', 'settings.mqtt_native.short_name'],
    ['hopLimit', 'settings.mqtt_native.hop_limit'],
    ['maxPerMinute', 'settings.mqtt_native.max_per_minute'],
    ['maxPerHour', 'settings.mqtt_native.max_per_hour'],
  ] as const;
  const saved = (key: (typeof fields)[number][0]) => (key === 'rootTopic' ? status?.config.rootTopic ?? '' : status?.config[key]);
  const changed = status && draft && !viewOnly ? fields.filter(([key]) => draft[key] !== saved(key)) : [];
  const base = `/source/${encodeURIComponent(sourceId)}/settings`;
  const pending =
    changed.length
      ? {
          scope: `${base}/mqtt-native-send`,
          title: t('settings.mqtt_native.title'),
          // The rows' own labels, maximums included.
          changes: changed.map(([key, label]) => t(label, { max: key === 'maxPerHour' ? status?.limits.hardMaxPerHour : status?.limits.hardMaxPerMinute })),
          discard: () => {
            for (const [key] of changed) {
              const v = saved(key);
              if (typeof v === 'number') form.setNumber(key as 'hopLimit' | 'maxPerMinute' | 'maxPerHour', v);
              else form.setText(key as 'rootTopic' | 'longName' | 'shortName', v ?? '');
            }
          },
        }
      : null;
  if (form.loadError === 'forbidden') return <StateView kind="noPermission" />;
  if (form.loadError) return <StateView kind="error" onRetry={form.reload} />;
  if (!status || !draft) return <StateView kind="loading" />;

  const off = viewOnly || saving;
  const needsTopic = !status.enabled && !form.canTurnOn;
  const toggleHelp = (
    <>
      <Warn>{t('settings.mqtt_native.warning')}</Warn>
      {form.readOnly && <span className={pages.note}>{t('settings.mqtt_native.read_only')}</span>}
      {needsTopic && !form.readOnly && <span className={pages.note}>{t('workspace.settings.mqtt_native.needs_root_topic')}</span>}
      {status.identityBlocker && !status.identity && <span className={pages.note}>{status.identityBlocker}</span>}
    </>
  );

  return (
    <>
      <LeaveGuard base={base} pending={pending} />
      <SettingGroup title={t('settings.mqtt_native.title')}>
        <SettingRow id="mqtt-native-enabled" label={t('settings.mqtt_native.toggle')} help={toggleHelp}>
          <SettingToggle
            checked={status.enabled}
            readOnly={off || (!status.enabled && (form.readOnly || needsTopic))}
            onChange={(on) => void form.setEnabled(on)}
          />
        </SettingRow>
        {status.identity && (
          <SettingRow
            id="mqtt-native-node-id"
            label={t('settings.mqtt_native.node_id')}
            help={t('settings.mqtt_native.names_now', { longName: status.identity.longName, shortName: status.identity.shortName })}
          >
            <code className={pages.code}>{status.identity.nodeId}</code>
          </SettingRow>
        )}
      </SettingGroup>
      <SettingGroup>
        <SettingRow id="mqtt-native-root-topic" label={t('settings.mqtt_native.root_topic')}>
          <SettingText value={draft.rootTopic} placeholder={status.rootTopicHint ?? 'msh/US'} mono readOnly={off} onChange={(v) => form.setText('rootTopic', v)} />
        </SettingRow>
        <SettingRow id="mqtt-native-long-name" label={t('settings.mqtt_native.long_name')}>
          <SettingText value={draft.longName} readOnly={off} onChange={(v) => form.setText('longName', v)} />
        </SettingRow>
        <SettingRow id="mqtt-native-short-name" label={t('settings.mqtt_native.short_name')}>
          <SettingText value={draft.shortName} readOnly={off} onChange={(v) => form.setText('shortName', v)} />
        </SettingRow>
        <SettingRow id="mqtt-native-hop-limit" label={t('settings.mqtt_native.hop_limit')}>
          <SettingNumber value={draft.hopLimit} min={0} max={status.limits.maxHopLimit} readOnly={off} onChange={(v) => form.setNumber('hopLimit', v)} />
        </SettingRow>
        <SettingRow id="mqtt-native-per-minute" label={t('settings.mqtt_native.max_per_minute', { max: status.limits.hardMaxPerMinute })}>
          <SettingNumber value={draft.maxPerMinute} min={1} max={status.limits.hardMaxPerMinute} readOnly={off} onChange={(v) => form.setNumber('maxPerMinute', v)} />
        </SettingRow>
        <SettingRow id="mqtt-native-per-hour" label={t('settings.mqtt_native.max_per_hour', { max: status.limits.hardMaxPerHour })}>
          <SettingNumber value={draft.maxPerHour} min={1} max={status.limits.hardMaxPerHour} readOnly={off} onChange={(v) => form.setNumber('maxPerHour', v)} />
        </SettingRow>
      </SettingGroup>
      <p className={pages.note}>{t('settings.mqtt_native.limits_note')}</p>
      {!viewOnly && (
        <button type="button" className={`${pages.button} ${pages.primary}`} disabled={saving} onClick={() => void form.saveSettings()}>
          {t('settings.mqtt_native.save')}
        </button>
      )}
    </>
  );
}
