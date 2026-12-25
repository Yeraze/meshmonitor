/**
 * MeshCore v1.19 telemetry subscription panel (issue #6695).
 *
 * Repeaters and sensors on v1.19 push their telemetry when a watched value
 * moves past a minimum delta. This panel turns that on for one node and sets
 * the deltas; the server sends and renews the subscription through the shared
 * 60 s mesh-TX spacing. Shown only to signed-in users, for repeater and sensor
 * nodes. Editing needs `configuration:write`.
 */
import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../contexts/AuthContext';
import { useCsrfFetch } from '../../hooks/useCsrfFetch';
import { NumberInput } from '../common/NumberInput';
import { MeshCoreReceiveOnlyNote } from './MeshCoreReceiveOnlyNote';
import {
  DEFAULT_TEMPERATURE_DELTA,
  DEFAULT_VOLTAGE_DELTA,
  MAX_TEMPERATURE_DELTA,
  MAX_VOLTAGE_DELTA,
  MIN_TEMPERATURE_DELTA,
  MIN_VOLTAGE_DELTA,
  type TelemetrySubscriptionError,
} from '../../utils/meshcoreTelemetrySubscription';
import styles from './MeshCoreTelemetrySubscription.module.css';

interface Props {
  baseUrl: string;
  sourceId: string;
  publicKey: string;
  receiveOnly?: boolean;
}

interface SubscriptionState {
  enabled: boolean;
  voltageDelta: number;
  temperatureDelta: number;
  active: boolean;
  expiresAt: number | null;
  scope: string | null;
  lastPushAt: number | null;
  cooldownUntil: number | null;
  lastError: TelemetrySubscriptionError | null;
  enabledCount: number;
  maxPerSource: number;
}

type Patch = Partial<Pick<SubscriptionState, 'enabled' | 'voltageDelta' | 'temperatureDelta'>>;

export const MeshCoreTelemetrySubscription: React.FC<Props> = ({ baseUrl, sourceId, publicKey, receiveOnly = false }) => {
  const { t } = useTranslation();
  const csrfFetch = useCsrfFetch();
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('configuration', 'write');

  const [state, setState] = useState<SubscriptionState | null>(null);
  const [voltageDraft, setVoltageDraft] = useState(DEFAULT_VOLTAGE_DELTA);
  const [tempDraft, setTempDraft] = useState(DEFAULT_TEMPERATURE_DELTA);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const endpoint = `${baseUrl}/api/sources/${encodeURIComponent(sourceId)}/meshcore/nodes/${encodeURIComponent(publicKey)}/telemetry-subscription`;
  // Drop a reply that lands after the user moved to another node (#5797).
  const currentEndpoint = useRef(endpoint);

  const apply = (data: SubscriptionState) => {
    setState(data);
    setVoltageDraft(data.voltageDelta);
    setTempDraft(data.temperatureDelta);
  };

  useEffect(() => {
    let cancelled = false;
    currentEndpoint.current = endpoint;
    setState(null);
    setError(null);
    void (async () => {
      try {
        const res = await csrfFetch(endpoint);
        const body = await res.json();
        if (!cancelled && body.success && body.data) apply(body.data as SubscriptionState);
      } catch {
        // Panel stays hidden when the state can't be read.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [endpoint, csrfFetch]);

  const save = async (patch: Patch) => {
    setSaving(true);
    setError(null);
    try {
      const res = await csrfFetch(endpoint, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const body = await res.json();
      if (currentEndpoint.current !== endpoint) return;
      if (body.success && body.data) {
        apply(body.data as SubscriptionState);
      } else {
        setError(body.error || t('meshcore.telemetry_sub.save_error', 'Failed to save'));
        if (state) apply(state);
      }
    } catch {
      if (currentEndpoint.current !== endpoint) return;
      setError(t('meshcore.telemetry_sub.save_error', 'Failed to save'));
      if (state) apply(state);
    } finally {
      setSaving(false);
    }
  };

  if (!state) return null;

  const commitDelta = (key: 'voltageDelta' | 'temperatureDelta', value: number, invalid: boolean) => {
    if (invalid || value === state[key]) return;
    void save({ [key]: value });
  };

  const errorText: Record<TelemetrySubscriptionError, string> = {
    no_credential: t('meshcore.telemetry_sub.err_no_credential', 'Login failed. Save a read-only or admin password for this node, or log in without a password if it lists this radio as an admin.'),
    guest_role: t('meshcore.telemetry_sub.err_guest_role', 'The saved password only grants guest access. Subscriptions need a read-only or admin password.'),
    refused: t('meshcore.telemetry_sub.err_refused', 'The node refused the subscription.'),
    no_reply: t('meshcore.telemetry_sub.err_no_reply', 'No reply from the node. It may run firmware older than 1.19.'),
  };

  let status: { text: string; tone: 'ok' | 'warn' | 'muted' };
  if (!state.enabled) {
    status = { text: t('meshcore.telemetry_sub.status_off', 'Off'), tone: 'muted' };
  } else if (state.cooldownUntil && state.cooldownUntil > Date.now()) {
    status = {
      text: t('meshcore.telemetry_sub.status_cooldown', 'Paused until {{time}} after repeated failures', {
        time: new Date(state.cooldownUntil).toLocaleTimeString(),
      }),
      tone: 'warn',
    };
  } else if (state.active && state.expiresAt) {
    status = {
      text: state.scope
        ? t('meshcore.telemetry_sub.status_active_scope', 'Active until {{time}} (scope {{scope}})', {
            time: new Date(state.expiresAt).toLocaleTimeString(),
            scope: state.scope,
          })
        : t('meshcore.telemetry_sub.status_active', 'Active until {{time}}', {
            time: new Date(state.expiresAt).toLocaleTimeString(),
          }),
      tone: 'ok',
    };
  } else {
    status = { text: t('meshcore.telemetry_sub.status_pending', 'Waiting to subscribe'), tone: 'muted' };
  }

  const nearFloor = voltageDraft < DEFAULT_VOLTAGE_DELTA || tempDraft < DEFAULT_TEMPERATURE_DELTA;
  const atCap = !state.enabled && state.enabledCount >= state.maxPerSource;
  const disabled = !canWrite || saving;

  return (
    <div className="node-details-block">
      <div className="node-details-header">
        <h3 className="node-details-title">{t('meshcore.telemetry_sub.title', 'Telemetry Subscription')}</h3>
      </div>
      <p className="hint">
        {t(
          'meshcore.telemetry_sub.hint',
          'MeshCore 1.19+ repeaters and sensors push telemetry when a value changes by more than the minimum below (checked every 60 s). Needs a saved read-only or admin password. Renewed hourly, sharing the 60-second mesh-TX spacing.',
        )}
      </p>
      <MeshCoreReceiveOnlyNote receiveOnly={receiveOnly} />

      <div className="node-details-grid">
        <div className="node-detail-card">
          <div className="node-detail-label">{t('meshcore.telemetry_sub.enabled_label', 'Subscribe')}</div>
          <div className="node-detail-value">
            <label className={styles.toggle}>
              <input
                type="checkbox"
                checked={state.enabled}
                disabled={disabled || atCap}
                onChange={(e) => void save({ enabled: e.target.checked })}
                aria-label={t('meshcore.telemetry_sub.enabled_label', 'Subscribe')}
              />
              <span>{status.text}</span>
            </label>
          </div>
        </div>

        <div className="node-detail-card">
          <div className="node-detail-label">{t('meshcore.telemetry_sub.voltage_label', 'Min voltage change (V)')}</div>
          <div className="node-detail-value">
            <NumberInput
              min={MIN_VOLTAGE_DELTA}
              max={MAX_VOLTAGE_DELTA}
              step={0.01}
              value={voltageDraft}
              onChange={setVoltageDraft}
              onBlur={(e) => commitDelta('voltageDelta', voltageDraft, e.currentTarget.dataset.numberInvalid === 'true')}
              disabled={disabled}
              className={styles.deltaInput}
            />
          </div>
        </div>

        <div className="node-detail-card">
          <div className="node-detail-label">{t('meshcore.telemetry_sub.temperature_label', 'Min temperature change (°C)')}</div>
          <div className="node-detail-value">
            <NumberInput
              min={MIN_TEMPERATURE_DELTA}
              max={MAX_TEMPERATURE_DELTA}
              step={0.1}
              value={tempDraft}
              onChange={setTempDraft}
              onBlur={(e) => commitDelta('temperatureDelta', tempDraft, e.currentTarget.dataset.numberInvalid === 'true')}
              disabled={disabled}
              className={styles.deltaInput}
            />
          </div>
        </div>

        {state.lastPushAt && (
          <div className="node-detail-card">
            <div className="node-detail-label">{t('meshcore.telemetry_sub.last_push', 'Last push')}</div>
            <div className="node-detail-value">{new Date(state.lastPushAt).toLocaleString()}</div>
          </div>
        )}
      </div>

      {nearFloor && (
        <p className={styles.warning} role="note">
          {t(
            'meshcore.telemetry_sub.near_floor',
            'Small minimums mean more pushes, up to one a minute from this node, each one a packet on the mesh.',
          )}
        </p>
      )}
      {atCap && (
        <p className={styles.warning} role="note">
          {t('meshcore.telemetry_sub.at_cap', 'This source already has {{max}} subscriptions, the most allowed.', {
            max: state.maxPerSource,
          })}
        </p>
      )}
      {state.enabled && state.lastError && <p className={styles.error} role="alert">{errorText[state.lastError]}</p>}
      {error && <p className={styles.error} role="alert">{error}</p>}
    </div>
  );
};
