/**
 * Per-node time-sync config panel for the MeshCore per-node detail view
 * (issue #4916).
 *
 * A sibling of `MeshCoreNodeTelemetryConfig` / `MeshCoreNodeNeighboursConfig`:
 * mounts in the DM/contact detail pane of `MeshCoreDirectMessagesView` for a
 * peer with a real 64-hex pubkey, reads/writes `(enabled, intervalMinutes)`
 * for the (sourceId, publicKey) pair from
 * `/api/sources/:id/meshcore/nodes/:publicKey/time-sync-config`, and offers a
 * manual "Sync Now" that hits `/time-sync`.
 *
 * Two things make this panel different from its two siblings, and both are
 * surfaced in the UI rather than left to the logs:
 *
 *  - It REQUIRES an admin login on file: a saved password, or a confirmed
 *    password-free login (`hasAclLogin`, #6939). `time` is a mutating firmware verb,
 *    so unlike a telemetry or neighbours read it cannot fall back to a guest
 *    session. The GET reports `hasSavedCredential`; without one, enabling the
 *    schedule would quietly do nothing every cycle, so we warn up front.
 *    That flag only proves a credential BLOB EXISTS, not that it still
 *    decrypts — rotating SESSION_SECRET leaves it `true` while every sync
 *    fails. The manual "Sync Now" path is what surfaces the real answer, so
 *    its no-credential error names rotation as a possible cause.
 *  - The interval floor is 60 minutes, not 1. One sync costs two packets on
 *    a remembered admin session (#5785) and four when it must log in first
 *    (worst case five when the session is stale), so the cheap-looking
 *    small numbers the other panels accept would be genuinely harmful here.
 *    The server rejects sub-floor values too — this is not a UI-only guard.
 *
 * Edits are gated by `configuration:write`. So is the manual sync, unlike the
 * telemetry/neighbours polls: it mutates the remote device's clock rather than
 * reading from it.
 */
import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../contexts/AuthContext';
import { useCsrfFetch } from '../../hooks/useCsrfFetch';
import { useToast } from '../ToastContainer';
import { MeshCoreReceiveOnlyNote } from './MeshCoreReceiveOnlyNote';
import { NumberInput } from '../common/NumberInput';
import { useMeshTxQueuedAction } from './hooks/useMeshTxQueuedAction';
import { MeshTxQueueStatus } from './MeshTxQueueStatus';

interface MeshCoreNodeTimeSyncConfigProps {
  /** Frontend basename (e.g. '' or '/meshmonitor'). */
  baseUrl: string;
  /** Owning source id (UUID). */
  sourceId: string;
  /** 64-char hex pubkey of the remote MeshCore node. */
  publicKey: string;
  /** True when this MeshCore source is in strict receive-only mode (#4547). */
  receiveOnly?: boolean;
  /** Display name of the node, for queue messages. */
  nodeLabel?: string;
}

interface TimeSyncConfigState {
  enabled: boolean;
  intervalMinutes: number;
  lastSyncAt: number | null;
  hasSavedCredential: boolean;
  /** A password-free login was confirmed as admin (#6939). */
  hasAclLogin: boolean;
}

/** Mirrors MIN/MAX/DEFAULT_INTERVAL_MINUTES in meshcoreTimeSyncScheduler.ts. */
const MIN_INTERVAL = 60;
const MAX_INTERVAL = 7 * 24 * 60;
const DEFAULT_INTERVAL = 720;

const DEFAULT_CFG: TimeSyncConfigState = {
  enabled: false,
  intervalMinutes: DEFAULT_INTERVAL,
  lastSyncAt: null,
  hasSavedCredential: false,
  hasAclLogin: false,
};

/** "12h" / "90m" — intervals here are hours-scale, so raw minutes read poorly. */
function formatInterval(minutes: number): string {
  if (minutes % 60 === 0) return `${minutes / 60}h`;
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export const MeshCoreNodeTimeSyncConfig: React.FC<MeshCoreNodeTimeSyncConfigProps> = ({
  baseUrl,
  sourceId,
  publicKey,
  receiveOnly = false,
  nodeLabel,
}) => {
  const { t } = useTranslation();
  const csrfFetch = useCsrfFetch();
  const { showToast } = useToast();
  const { hasPermission } = useAuth();
  const canWriteConfig = hasPermission('configuration', 'write');
  // Unlike the telemetry/neighbours polls, a manual sync MUTATES the remote
  // device, so it needs configuration:write to match the backend route.
  const canSync = canWriteConfig;

  const [cfg, setCfg] = useState<TimeSyncConfigState>(DEFAULT_CFG);
  const [intervalDraft, setIntervalDraft] = useState<string>(String(DEFAULT_INTERVAL));
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const syncAction = useMeshTxQueuedAction(sourceId, 'time-sync', publicKey);

  const endpoint = `${baseUrl}/api/sources/${encodeURIComponent(sourceId)}/meshcore/nodes/${encodeURIComponent(publicKey)}/time-sync-config`;
  // The endpoint names the node. A reply that lands after the user has moved
  // to another node belongs to the old one, so it is dropped (#5797).
  const currentEndpoint = useRef(endpoint);
  const mcPrefix = `${baseUrl}/api/sources/${encodeURIComponent(sourceId)}/meshcore`;

  const applyResponse = (d: Record<string, unknown>): TimeSyncConfigState => ({
    enabled: Boolean(d.enabled),
    intervalMinutes: typeof d.intervalMinutes === 'number' ? d.intervalMinutes : DEFAULT_INTERVAL,
    lastSyncAt: (d.lastSyncAt as number | null) ?? null,
    hasSavedCredential: Boolean(d.hasSavedCredential),
    hasAclLogin: Boolean(d.hasAclLogin),
  });

  // Refetch whenever the selected node or source changes.
  useEffect(() => {
    let cancelled = false;
    currentEndpoint.current = endpoint;
    setLoading(true);
    setError(null);
    setSaved(false);
    void (async () => {
      try {
        const response = await csrfFetch(endpoint);
        const data = await response.json();
        if (cancelled) return;
        if (data.success && data.data) {
          const next = applyResponse(data.data);
          setCfg(next);
          setIntervalDraft(String(next.intervalMinutes));
        } else {
          setError(data.error || t('meshcore.time_sync_config.load_error', 'Failed to load config'));
        }
      } catch (_err) {
        if (!cancelled) {
          setError(t('meshcore.time_sync_config.load_error', 'Failed to load config'));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [endpoint, csrfFetch, t]);

  // `rollback` restores what the control showed before this save. It runs
  // only when the save fails for the node still on screen.
  const save = async (patch: { enabled?: boolean; intervalMinutes?: number }, rollback: () => void) => {
    const isStale = () => currentEndpoint.current !== endpoint;
    setSaving(true);
    setSaved(false);
    setError(null);
    try {
      const response = await csrfFetch(endpoint, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = await response.json();
      if (isStale()) return;
      if (data.success && data.data) {
        setCfg(applyResponse(data.data));
        setSaved(true);
        window.setTimeout(() => setSaved(false), 1800);
      } else {
        rollback();
        setError(data.error || t('meshcore.time_sync_config.save_error', 'Failed to save'));
      }
    } catch (_err) {
      if (isStale()) return;
      rollback();
      setError(t('meshcore.time_sync_config.save_error', 'Failed to save'));
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = (next: boolean) => {
    const before = cfg.enabled;
    setCfg((prev) => ({ ...prev, enabled: next }));
    void save({ enabled: next }, () => setCfg((prev) => ({ ...prev, enabled: before })));
  };

  const showIntervalRangeError = () => {
    setError(
      t(
        'meshcore.time_sync_config.interval_range',
        `Interval must be between ${MIN_INTERVAL} and ${MAX_INTERVAL} minutes`,
      ),
    );
  };

  const handleIntervalCommit = () => {
    const n = parseInt(intervalDraft, 10);
    if (!Number.isFinite(n) || n < MIN_INTERVAL || n > MAX_INTERVAL) {
      showIntervalRangeError();
      return;
    }
    if (n === cfg.intervalMinutes) return;
    const before = cfg.intervalMinutes;
    void save({ intervalMinutes: n }, () => setIntervalDraft(String(before)));
  };

  const syncNow = async () => {
    const result = await syncAction.run({
      fetcher: csrfFetch,
      label: t('meshcore.time_sync_config.sync_title', 'Sync Now'),
      nodeLabel,
      mcPrefix,
      path: `nodes/${encodeURIComponent(publicKey)}/time-sync`,
      body: {},
    });
    if (result?.txDisabled) {
      showToast(
        t(
          'meshcore.receive_only.blocked_toast',
          'Receive-only mode is on for this MeshCore source — nothing was sent.',
        ),
        'warning',
      );
    }
  };

  let syncMsg: { kind: 'ok' | 'err'; text: string } | null = null;
  if (syncAction.phase === 'done') {
    syncMsg = {
      kind: 'ok',
      text: t('meshcore.time_sync_config.sync_ok', 'Clock pushed to repeater.'),
    };
  } else if (syncAction.phase === 'error' && !syncAction.result?.txDisabled) {
    syncMsg = syncAction.result?.code === 'NO_SAVED_CREDENTIAL'
      // The blob exists (so hasSavedCredential was true and no warning showed)
      // but no longer decrypts, which is what rotating SESSION_SECRET does.
      ? {
        kind: 'err',
        text: t(
          'meshcore.time_sync_config.sync_no_credential',
          'Could not log in to this node as admin. It may be out of reach. If you saved a password, a SESSION_SECRET change may have made it unreadable. Log in again from the remote console, with or without a password.',
        ),
      }
      : {
        kind: 'err',
        text: syncAction.result?.error || t('meshcore.time_sync_config.sync_error', 'Time sync failed'),
      };
  }
  // The server stamped lastTimeSyncAt; reflect it without a refetch.
  const shownLastSyncAt = syncAction.phase === 'done'
    ? ((syncAction.result?.data?.syncedAt as number | undefined) ?? cfg.lastSyncAt)
    : cfg.lastSyncAt;

  return (
    <div className="node-details-block">
      <div className="node-details-header">
        <h3 className="node-details-title">
          {t('meshcore.time_sync_config.title', 'Time Sync')}
        </h3>
      </div>

      <p className="hint" style={{ marginBottom: '0.75rem' }}>
        {t(
          'meshcore.time_sync_config.hint',
          "Periodically push this server's clock to the repeater's RTC, which has no NTP or GPS of its own. Each sync costs two packets on the air (the time command and its reply) while the admin session is remembered, and four when it must log in first, so the minimum interval is 1 hour and the default is 12. Spacing is shared with Telemetry and Neighbours Retrieval, and tracked separately from both.",
        )}
      </p>

      {!canWriteConfig && (
        <div
          className="meshcore-empty-state"
          style={{ marginBottom: '0.75rem', color: 'var(--color-warning)' }}
          role="status"
        >
          {t(
            'meshcore.config.permission_denied',
            "You don't have permission to change configuration for this source.",
          )}
        </div>
      )}

      {/*
        Blob-existence check only — see the header doc. A saved-then-invalidated
        credential still reports true here and is caught by "Sync Now" instead.
      */}
      {!loading && !cfg.hasSavedCredential && !cfg.hasAclLogin && (
        <div
          className="meshcore-empty-state"
          style={{ marginBottom: '0.75rem', color: 'var(--color-warning)' }}
          role="status"
        >
          {t(
            'meshcore.time_sync_config.no_credential',
            'No admin login is on file for this node. Setting the clock is an admin operation, so scheduled syncs will fail until you log in and save the password, or log in without a password if the node lists this radio as an admin.',
          )}
        </div>
      )}

      {loading ? (
        <div className="meshcore-empty-state">
          {t('meshcore.time_sync_config.loading', 'Loading…')}
        </div>
      ) : (
        <div className="node-details-grid">
          <div className="node-detail-card">
            <div className="node-detail-label">
              {t('meshcore.time_sync_config.enabled_label', 'Auto time sync')}
            </div>
            <div className="node-detail-value">
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
                <input
                  type="checkbox"
                  checked={cfg.enabled}
                  onChange={(e) => handleToggle(e.target.checked)}
                  disabled={!canWriteConfig || saving}
                />
                <span>{t('meshcore.time_sync_config.enable_checkbox', 'Enable auto time sync')}</span>
              </label>
            </div>
          </div>

          <div className="node-detail-card">
            <div className="node-detail-label">
              {t('meshcore.time_sync_config.interval_label', 'Interval (minutes)')}
            </div>
            <div className="node-detail-value">
              <NumberInput
                min={MIN_INTERVAL}
                max={MAX_INTERVAL}
                step={60}
                integer
                value={intervalDraft === '' ? null : Number(intervalDraft)}
                onChange={(v) => setIntervalDraft(String(v))}
                // Commits on blur. Blank or out-of-range text stays in the field,
                // outlined, with the range shown, and is not sent (#5649).
                onBlur={(e) => {
                  if (e.currentTarget.dataset.numberInvalid === 'true') {
                    showIntervalRangeError();
                    return;
                  }
                  handleIntervalCommit();
                }}
                disabled={!canWriteConfig || saving}
                aria-label={t('meshcore.time_sync_config.interval_label', 'Interval (minutes)')}
                style={{ width: '6rem' }}
              />
              <span className="hint" style={{ marginLeft: '0.5rem' }}>
                {formatInterval(cfg.intervalMinutes)}
              </span>
            </div>
          </div>

          {shownLastSyncAt && (
            <div className="node-detail-card node-detail-card-2col">
              <div className="node-detail-label">
                {t('meshcore.time_sync_config.last_sync', 'Last sync')}
              </div>
              <div className="node-detail-value">
                {new Date(shownLastSyncAt).toLocaleString()}
              </div>
            </div>
          )}
        </div>
      )}

      <div style={{ marginTop: '1rem', borderTop: '1px solid var(--color-surface)', paddingTop: '0.75rem' }}>
        <div className="node-details-header">
          <h4 className="node-details-title" style={{ fontSize: '0.95rem' }}>
            {t('meshcore.time_sync_config.sync_title', 'Sync Now')}
          </h4>
        </div>
        <p className="hint" style={{ marginBottom: '0.5rem' }}>
          {t(
            'meshcore.time_sync_config.sync_hint',
            "Push the clock immediately, outside the scheduled interval. Subject to the same 60-second mesh-TX spacing: a click during the cooldown is queued and sent when the radio is free. The firmware refuses to move a clock backwards, so a repeater running ahead of this server will reject the push.",
          )}
        </p>
        <MeshCoreReceiveOnlyNote receiveOnly={receiveOnly} />
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn-secondary"
            onClick={() => void syncNow()}
            disabled={!canSync || syncAction.busy || receiveOnly}
            title={
              receiveOnly
                ? t(
                    'meshcore.receive_only.control_tooltip',
                    'Receive-only mode is on for this MeshCore source. Turn it off in MeshCore Settings to use this.',
                  )
                : undefined
            }
          >
            {syncAction.busy
              ? t('meshcore.time_sync_config.syncing', 'Syncing…')
              : t('meshcore.time_sync_config.sync_button', 'Sync Clock')}
          </button>
        </div>
        <MeshTxQueueStatus
          phase={syncAction.phase}
          secondsLeft={syncAction.secondsLeft}
          position={syncAction.position}
          replaced={syncAction.replaced}
          supersededAction={syncAction.supersededByLabel}
          supersededKey={syncAction.supersededBy?.action}
        />
        {syncMsg && (
          <div
            className="meshcore-empty-state"
            style={{
              marginTop: '0.5rem',
              color: syncMsg.kind === 'ok' ? 'var(--color-success)' : 'var(--color-error)',
            }}
            role={syncMsg.kind === 'ok' ? 'status' : 'alert'}
          >
            {syncMsg.text}
          </div>
        )}
      </div>

      {error && (
        <div className="meshcore-empty-state" style={{ marginTop: '0.5rem', color: 'var(--color-error)' }} role="alert">
          {error}
        </div>
      )}
      {saved && (
        <div className="meshcore-empty-state" style={{ marginTop: '0.5rem', color: 'var(--color-success)' }} role="status">
          {t('meshcore.time_sync_config.saved', 'Saved.')}
        </div>
      )}
    </div>
  );
};
