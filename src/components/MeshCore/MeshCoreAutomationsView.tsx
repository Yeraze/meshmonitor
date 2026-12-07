import React, { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useCsrfFetch } from '../../hooks/useCsrfFetch';
import { useSaveBar } from '../../hooks/useSaveBar';
import { NumberInput } from '../common/NumberInput';
import { NumberInputScope } from '../common/NumberInputScope';
import { useNumberInputScope } from '../common/numberInputScopeContext';
import { useAuth } from '../../contexts/AuthContext';
import { AutomationEngineNoteContext } from '../shared/config/automationEngineNoteContext';
import { MeshCoreAutoAckSection } from './MeshCoreAutoAckSection';
import { MeshCoreAutoAnnounceSection } from './MeshCoreAutoAnnounceSection';
import { MeshCoreAutoResponderSection } from './MeshCoreAutoResponderSection';
import { MeshCoreAutoPingSection } from './MeshCoreAutoPingSection';
import { MeshCoreForwardingSection } from './MeshCoreForwardingSection';
import { MeshCoreTimerTriggersSection } from './MeshCoreTimerTriggersSection';
import { AutomationMeshWarning } from '../AutomationMeshWarning';
import { FloodFeatureConfirmDialog } from '../FloodFeatureConfirmDialog';
import { MeshCorePathfindingFilterSection } from './MeshCorePathfindingFilterSection';
import { MeshCoreAutoDeleteByDistanceSection } from './MeshCoreAutoDeleteByDistanceSection';
import { MeshCoreTimeSyncSection } from './MeshCoreTimeSyncSection';
import { MeshCoreRemoteTelemetrySection } from './MeshCoreRemoteTelemetrySection';
import { MeshCoreAutoFavoriteSection } from './MeshCoreAutoFavoriteSection';
import { MeshCoreAutoWelcomeSection } from './MeshCoreAutoWelcomeSection';
import { MeshCoreAutoFloodBudget, MeshCoreAutoPathfindingImpactWarning, MeshCoreAutoPathfindingLowValueWarning, type AutoFloodStatsView } from './MeshCoreAutoFloodBudget';
import { AUTO_FLOOD_BUDGET_DEFAULT, clampAutoFloodBudget } from '../../utils/meshcoreAutoFloodBudget';
import { AutomationTokenReference } from '../AutomationTokenReference';
import { buildMeshCoreTokenGroups } from './meshcoreAutomationTokens';
import { UiIcon } from '../icons';
import SectionNav from '../SectionNav';
import { meshcoreAutomationNavItems } from '../search/configSections';
import navStyles from './MeshCoreSectionNav.module.css';
import sectionNavLayout from '../SectionNav.module.css';

interface MeshCoreAutomationsViewProps {
  baseUrl: string;
  sourceId: string;
  /** True when this MeshCore source is in strict receive-only mode (#4547
   *  Phase 2). Threaded to all five automation sections; each renders a
   *  paused note while keeping its configuration inputs editable (interview
   *  decision 5) — only "Send Now" / "Run now" get disabled, wired in WP4. */
  receiveOnly?: boolean;
  /** True for a Companion source. Auto Ping (#5953) is Companion-only, so
   *  its section and nav chip render only then. */
  isCompanionSource?: boolean;
}

interface PathfindingSettings {
  enabled: boolean;
  pathDiscoveryEnabled: boolean;
  neighborsEnabled: boolean;
  intervalMinutes: number;
  repeatHours: number;
  /** #6748: automatic floods per rolling 24 h (0-48, 0 = none). */
  autoFloodBudgetPerDay: number;
  schedulerRunning: boolean;
  lastRunAt: number | null;
}

const DEFAULTS: PathfindingSettings = {
  enabled: false,
  pathDiscoveryEnabled: true,
  neighborsEnabled: true,
  intervalMinutes: 5,
  repeatHours: 24,
  autoFloodBudgetPerDay: AUTO_FLOOD_BUDGET_DEFAULT,
  schedulerRunning: false,
  lastRunAt: null,
};

export const MeshCoreAutomationsView: React.FC<MeshCoreAutomationsViewProps> = ({ baseUrl, sourceId, receiveOnly = false, isCompanionSource = false }) => {
  const { t } = useTranslation();
  const csrfFetch = useCsrfFetch();
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('automation', 'write');
  const canReadEngine = hasPermission('automations', 'read');

  const [settings, setSettings] = useState<PathfindingSettings>(DEFAULTS);
  const [initial, setInitial] = useState<PathfindingSettings>(DEFAULTS);
  const [hasChanges, setHasChanges] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [floodStats, setFloodStats] = useState<AutoFloodStatsView | null>(null);
  const [confirmPathfinding, setConfirmPathfinding] = useState(false);

  const fetchSettings = useCallback(async () => {
    try {
      const res = await csrfFetch(`${baseUrl}/api/sources/${sourceId}/meshcore/automation/pathfinding`);
      if (res.ok) {
        const json = await res.json();
        if (json.success && json.data) {
          const s: PathfindingSettings = {
            enabled: json.data.enabled ?? false,
            pathDiscoveryEnabled: json.data.pathDiscoveryEnabled ?? true,
            neighborsEnabled: json.data.neighborsEnabled ?? true,
            intervalMinutes: json.data.intervalMinutes ?? 5,
            repeatHours: json.data.repeatHours ?? 24,
            autoFloodBudgetPerDay: clampAutoFloodBudget(json.data.autoFloodBudgetPerDay),
            schedulerRunning: json.data.schedulerRunning ?? false,
            lastRunAt: json.data.lastRunAt ?? null,
          };
          setSettings(s);
          setInitial(s);
          setFloodStats(json.data.floodStats ?? null);
          setLoaded(true);
        }
      }
    } catch {
      // ignore fetch errors on load
    }
  }, [baseUrl, sourceId, csrfFetch]);

  useEffect(() => {
    void fetchSettings();
  }, [fetchSettings]);

  useEffect(() => {
    if (!loaded) return;
    const changed =
      settings.enabled !== initial.enabled ||
      settings.pathDiscoveryEnabled !== initial.pathDiscoveryEnabled ||
      settings.neighborsEnabled !== initial.neighborsEnabled ||
      settings.intervalMinutes !== initial.intervalMinutes ||
      settings.repeatHours !== initial.repeatHours ||
      settings.autoFloodBudgetPerDay !== initial.autoFloodBudgetPerDay;
    setHasChanges(changed);
  }, [settings, initial, loaded]);

  const handleSave = useCallback(async () => {
    setIsSaving(true);
    try {
      const res = await csrfFetch(`${baseUrl}/api/sources/${sourceId}/meshcore/automation/pathfinding`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled: settings.enabled,
          pathDiscoveryEnabled: settings.pathDiscoveryEnabled,
          neighborsEnabled: settings.neighborsEnabled,
          intervalMinutes: settings.intervalMinutes,
          repeatHours: settings.repeatHours,
          autoFloodBudgetPerDay: clampAutoFloodBudget(settings.autoFloodBudgetPerDay),
        }),
      });
      if (!res.ok) {
        if (res.status === 403) return;
        throw new Error(`Server returned ${res.status}`);
      }
      const json = await res.json();
      const updated = {
        ...settings,
        schedulerRunning: json.data?.schedulerRunning ?? settings.schedulerRunning,
        lastRunAt: json.data?.lastRunAt ?? settings.lastRunAt,
      };
      setSettings(updated);
      setInitial(updated);
      setHasChanges(false);
    } catch (error) {
      console.error('Failed to save auto-pathfinding settings:', error);
    } finally {
      setIsSaving(false);
    }
  }, [settings, baseUrl, sourceId, csrfFetch]);

  const handleDismiss = useCallback(() => {
    setSettings(initial);
    setHasChanges(false);
  }, [initial]);

  const numberScope = useNumberInputScope();
  useSaveBar({
    numberScope,
    id: 'meshcore-auto-pathfinding',
    sectionName: t('meshcore.automation.pathfinding.title', 'Auto-Pathfinding'),
    hasChanges,
    isSaving,
    onSave: handleSave,
    onDismiss: handleDismiss,
  });

  const update = <K extends keyof PathfindingSettings>(key: K, value: PathfindingSettings[K]) => {
    setSettings(prev => ({ ...prev, [key]: value }));
  };

  return (
    <AutomationEngineNoteContext.Provider value={canReadEngine}>
    <NumberInputScope scope={numberScope}>
    <div className="meshcore-automations-view" style={{ padding: 'var(--meshcore-pane-padding, 1rem)', overflowY: 'auto', height: '100%', minHeight: 0 }}>
      <h1 style={{ marginBottom: '1.5rem' }}>
        {t('meshcore.automation.title', 'Automations')}
      </h1>

      {/* Picker + content share one flex row on a landscape phone (#6211): the
          picker becomes a left rail so the content keeps the full usable height. */}
      <div className={sectionNavLayout.shell}>
      <SectionNav
        className={navStyles.nav}
        searchable
        searchPlaceholder={t('config_search.filter_automation', 'Search automations...')}
        searchLabel={t('config_search.filter_automation', 'Search automations...')}
        noMatchesLabel={t('config_search.no_sections', 'No matching sections')}
        items={meshcoreAutomationNavItems(t, { includeAutoPing: isCompanionSource })}
      />
      <div className={sectionNavLayout.body}>

      <AutomationMeshWarning />

      {/* Single source-of-truth token reference for the whole page. */}
      <AutomationTokenReference
        title={t('meshcore.automation.tokens.title', 'Available message tokens')}
        intro={t(
          'meshcore.automation.tokens.intro',
          'These placeholders are substituted in the message templates below. Reply tokens only expand when responding to a received message.',
        )}
        groups={buildMeshCoreTokenGroups({
          replyTitle: t('meshcore.automation.tokens.reply_title', 'When replying (Auto-Acknowledge, Auto-Responder)'),
          replyNote: t('meshcore.automation.tokens.reply_note', 'Resolved from the message that triggered the reply.'),
          globalTitle: t('meshcore.automation.tokens.global_title', 'Available everywhere'),
          globalNote: t('meshcore.automation.tokens.global_note', 'Also work in Auto-Announce and Timer Triggers.'),
        })}
        footer={
          <>
            <UiIcon name="sparkles" size={15} /> {t('meshcore.automation.tokens.engine_tip', 'Want maximum flexibility? Try the')}{' '}
            <Link to="/automations" style={{ color: 'var(--color-accent-alt)', fontWeight: 'bold' }}>
              {t('automation.engine_link', 'Automation Engine')}
            </Link>{' '}
            {t('meshcore.automation.tokens.engine_tip2', '— build global “when this happens, do that” workflows across every source.')}
          </>
        }
      />

      {/* Auto Welcome (#6224): greet each newly discovered node once. */}
      <div id="meshcore-automation-auto-welcome">
        <MeshCoreAutoWelcomeSection baseUrl={baseUrl} sourceId={sourceId} />
      </div>

      {/* Auto Favorite (#6224): sweep favourites active contacts, un-favourites stale ones. */}
      <div id="meshcore-automation-auto-favorite">
        <MeshCoreAutoFavoriteSection baseUrl={baseUrl} sourceId={sourceId} />
      </div>

      {/* Auto-Pathfinding Section. Header and body share one wrapper so the
          section filter hides both. */}
      <div id="meshcore-automation-pathfinding">
        <div className="automation-section-header" style={{
          display: 'flex',
          alignItems: 'center',
          marginBottom: '1.5rem',
          padding: '1rem 1.25rem',
          background: 'var(--color-surface-hover)',
          border: '1px solid var(--color-surface-active)',
          borderRadius: '8px',
        }}>
          <h2 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
            <input
              type="checkbox"
              checked={settings.enabled}
              // Turning it on asks first: it floods the mesh.
              onChange={(e) => (e.target.checked ? setConfirmPathfinding(true) : update('enabled', false))}
              disabled={!canWrite}
              style={{ width: 'auto', margin: 0, cursor: canWrite ? 'pointer' : 'default' }}
            />
            {t('meshcore.automation.pathfinding.title', 'Auto-Pathfinding')}
          </h2>
          {settings.schedulerRunning && (
            <span style={{
              marginLeft: 'auto',
              fontSize: '0.8rem',
              padding: '0.25rem 0.5rem',
              borderRadius: '4px',
              background: 'var(--color-success)',
              color: 'var(--color-bg)',
            }}>
              {t('meshcore.automation.running', 'Running')}
            </span>
          )}
        </div>

        <MeshCoreAutoPathfindingLowValueWarning />
        <MeshCoreAutoPathfindingImpactWarning />

        <div className="settings-section" style={{
          opacity: settings.enabled ? 1 : 0.5,
          transition: 'opacity 0.2s',
          pointerEvents: settings.enabled ? 'auto' : 'none',
        }}>
          <p style={{ marginBottom: '1.5rem', color: 'var(--color-text-subtle)', lineHeight: '1.5', marginLeft: '1.75rem' }}>
            {t('meshcore.automation.pathfinding.description',
              'Automatically discover paths and collect neighbor information from your MeshCore contacts on a recurring schedule.')}
          </p>

          {/* Path Discovery for Companions */}
          <div style={{
            padding: '1rem 1.25rem',
            marginBottom: '1rem',
            background: 'var(--color-surface)',
            border: '1px solid var(--color-surface-hover)',
            borderRadius: '8px',
          }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', cursor: canWrite ? 'pointer' : 'default' }}>
              <input
                type="checkbox"
                checked={settings.pathDiscoveryEnabled}
                onChange={(e) => update('pathDiscoveryEnabled', e.target.checked)}
                disabled={!canWrite}
                style={{ width: 'auto', margin: 0 }}
              />
              <div>
                <strong>{t('meshcore.automation.pathfinding.path_discovery', 'Path Discovery for Companions')}</strong>
                <p style={{ margin: '0.25rem 0 0', fontSize: '0.85rem', color: 'var(--color-text-subtle)' }}>
                  {t('meshcore.automation.pathfinding.path_discovery_desc',
                    'Sends a path discovery request (a flood) to each Companion contact with no known path. A contact that ignores one request gets no more until it is heard again.')}
                </p>
              </div>
            </label>
          </div>

          {/* Neighbors for Repeaters */}
          <div style={{
            padding: '1rem 1.25rem',
            marginBottom: '1.5rem',
            background: 'var(--color-surface)',
            border: '1px solid var(--color-surface-hover)',
            borderRadius: '8px',
          }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', cursor: canWrite ? 'pointer' : 'default' }}>
              <input
                type="checkbox"
                checked={settings.neighborsEnabled}
                onChange={(e) => update('neighborsEnabled', e.target.checked)}
                disabled={!canWrite}
                style={{ width: 'auto', margin: 0 }}
              />
              <div>
                <strong>{t('meshcore.automation.pathfinding.neighbors', 'Neighbors for Repeaters')}</strong>
                <p style={{ margin: '0.25rem 0 0', fontSize: '0.85rem', color: 'var(--color-text-subtle)' }}>
                  {t('meshcore.automation.pathfinding.neighbors_desc',
                    'Queries the neighbor list from each Repeater contact. Returns nearby nodes with signal quality information.')}
                </p>
              </div>
            </label>
          </div>

          {/* Interval between commands */}
          <div className="setting-item" style={{ marginBottom: '1rem' }}>
            <label htmlFor="pathfindingInterval">
              {t('meshcore.automation.pathfinding.interval', 'Time between commands (minutes)')}
              <span className="setting-description" style={{ display: 'block', fontSize: '0.85rem', color: 'var(--color-text-subtle)' }}>
                {t('meshcore.automation.pathfinding.interval_desc',
                  'Delay between each individual path discovery or neighbor request to avoid flooding the mesh.')}
              </span>
            </label>
            <NumberInput
              id="pathfindingInterval"
              min={3}
              max={60}
              integer
              value={settings.intervalMinutes}
              onChange={(v) => update('intervalMinutes', v)}
              disabled={!canWrite}
              className="setting-input"
              style={{ width: '100px', marginTop: '0.5rem' }}
            />
          </div>

          {/* Repeat interval */}
          <div className="setting-item" style={{ marginBottom: '1rem' }}>
            <label htmlFor="pathfindingRepeat">
              {t('meshcore.automation.pathfinding.repeat', 'Repeat every (hours)')}
              <span className="setting-description" style={{ display: 'block', fontSize: '0.85rem', color: 'var(--color-text-subtle)' }}>
                {t('meshcore.automation.pathfinding.repeat_desc',
                  'How often the full cycle runs. All eligible contacts are processed in each cycle.')}
              </span>
            </label>
            <NumberInput
              id="pathfindingRepeat"
              min={1}
              max={168}
              integer
              value={settings.repeatHours}
              onChange={(v) => update('repeatHours', v)}
              disabled={!canWrite}
              className="setting-input"
              style={{ width: '100px', marginTop: '0.5rem' }}
            />
          </div>

          {/* Daily automatic-flood budget (#6748) */}
          <MeshCoreAutoFloodBudget
            budget={settings.autoFloodBudgetPerDay}
            onBudgetChange={(v) => update('autoFloodBudgetPerDay', v)}
            canWrite={canWrite}
            intervalMinutes={settings.intervalMinutes}
            repeatHours={settings.repeatHours}
            pathDiscoveryEnabled={settings.pathDiscoveryEnabled}
            stats={floodStats}
          />

          {/* Last run info */}
          {settings.lastRunAt ? (
            <p style={{ fontSize: '0.85rem', color: 'var(--color-text-subtle)', marginTop: '1rem' }}>
              {t('meshcore.automation.pathfinding.last_run', 'Last run')}: {new Date(settings.lastRunAt).toLocaleString()}
            </p>
          ) : null}

          {/* Target Filter (#4024) */}
          <MeshCorePathfindingFilterSection baseUrl={baseUrl} sourceId={sourceId} canWrite={canWrite} receiveOnly={receiveOnly} />
        </div>
      </div>
      <FloodFeatureConfirmDialog
        isOpen={confirmPathfinding}
        featureName={t('meshcore.automation.pathfinding.title', 'Auto-Pathfinding')}
        onConfirm={() => {
          update('enabled', true);
          setConfirmPathfinding(false);
        }}
        onCancel={() => setConfirmPathfinding(false)}
      />

      {/* Remote Telemetry overview (#6224): central view/manage of per-node polling. */}
      <div id="meshcore-automation-remote-telemetry">
        <MeshCoreRemoteTelemetrySection baseUrl={baseUrl} sourceId={sourceId} />
      </div>

      {/* Auto Ping Section (#5953): Companion sources only. */}
      {isCompanionSource && (
        <div id="meshcore-automation-auto-ping">
          <MeshCoreAutoPingSection baseUrl={baseUrl} sourceId={sourceId} receiveOnly={receiveOnly} />
        </div>
      )}

      {/* Time Sync overview (#6224): central view/manage of per-node time sync. */}
      <div id="meshcore-automation-time-sync">
        <MeshCoreTimeSyncSection baseUrl={baseUrl} sourceId={sourceId} />
      </div>

      {/* Auto-Acknowledge Section */}
      <div id="meshcore-automation-auto-ack">
        <MeshCoreAutoAckSection baseUrl={baseUrl} sourceId={sourceId} receiveOnly={receiveOnly} />
      </div>

      {/* Auto-Announce Section */}
      <div id="meshcore-automation-auto-announce">
        <MeshCoreAutoAnnounceSection baseUrl={baseUrl} sourceId={sourceId} receiveOnly={receiveOnly} />
      </div>

      {/* Auto-Responder Section */}
      <div id="meshcore-automation-auto-responder">
        <MeshCoreAutoResponderSection baseUrl={baseUrl} sourceId={sourceId} receiveOnly={receiveOnly} />
      </div>

      {/* Forwarding Section (#5446) */}
      <div id="meshcore-automation-forwarding">
        <MeshCoreForwardingSection baseUrl={baseUrl} sourceId={sourceId} receiveOnly={receiveOnly} />
      </div>

      {/* Timer Triggers Section */}
      <div id="meshcore-automation-timer-triggers">
        <MeshCoreTimerTriggersSection baseUrl={baseUrl} sourceId={sourceId} receiveOnly={receiveOnly} />
      </div>

      {/* Auto Delete by Distance Section (#6224): local purge, never transmits,
          so it is available even for receive-only sources. */}
      <div id="meshcore-automation-auto-delete-distance">
        <MeshCoreAutoDeleteByDistanceSection baseUrl={baseUrl} sourceId={sourceId} />
      </div>
      </div>
      </div>
    </div>
    </NumberInputScope>
    </AutomationEngineNoteContext.Provider>
  );
};
