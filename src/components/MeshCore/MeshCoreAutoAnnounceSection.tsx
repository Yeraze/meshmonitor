import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import ScheduleTimezoneHint from '../ScheduleTimezoneHint';
import { isValidCron } from 'cron-validator';
import { useCsrfFetch } from '../../hooks/useCsrfFetch';
import { useToast } from '../ToastContainer';
import { useAuth } from '../../contexts/AuthContext';
import { useSaveBar } from '../../hooks/useSaveBar';
import { NumberInput } from '../common/NumberInput';
import { NumberInputScope } from '../common/NumberInputScope';
import { useNumberInputScope } from '../common/numberInputScopeContext';
import { ScopeSelectField, type ScopeMode } from './ScopeSelectField';
import { SenderNameField } from './SenderNameField';
import { MESHCORE_AUTOMATION_TOKENS } from './meshcoreAutomationTokens';
import { ConfigSection } from '../shared/config/ConfigSection';
import { AutomationEngineNote } from '../shared/config/AutomationEngineNote';
import { ConfigGroup } from '../shared/config/ConfigGroup';
import { TokenInsertButtons } from '../shared/automation/TokenInsertButtons';
import { meshCoreReceiveOnlyText } from './meshCoreReceiveOnlyText';
import { isTxDisabledBody } from '../../utils/txDisabled';
import { SplitLongMessagesField } from '../shared/automation/SplitLongMessagesField';
import { MeshCoreAdvertModeField } from './MeshCoreAdvertModeField';
import { DEFAULT_MESHCORE_ADVERT_MODE, isMeshCoreAdvertMode, type MeshCoreAdvertMode } from '../../types/meshcoreAdvert';
import { insertTokenAtSelection } from '../../utils/tokenInsert';

interface MeshCoreAutoAnnounceSectionProps {
  baseUrl: string;
  sourceId: string;
  /** True when this MeshCore source is in strict receive-only mode (#4547
   *  Phase 2). Plumbed here in WP1; WP4 renders the paused note and gates
   *  "Send Now". */
  receiveOnly?: boolean;
}

interface AutoAnnounceSettings {
  enabled: boolean;
  intervalHours: number;
  message: string;
  channelIndexes: number[];
  splitLongMessages: boolean;
  announceOnStart: boolean;
  useSchedule: boolean;
  schedule: string;
  advertEnabled: boolean;
  advertDelaySeconds: number;
  /** Reach of the advert burst. The server reports flood for a burst saved before this existed. */
  advertMode: MeshCoreAdvertMode;
  /** MeshCore scope/region for the announcement (#3833). No trigger, so no 'trigger' mode. */
  scopeMode: ScopeMode;
  scopeName: string;
  /** Sender name the announcement goes out under (#6341 P4). '' = node name. */
  senderName: string;
}

interface MeshCoreChannelRow {
  id: number;
  name: string;
}

const DEFAULT_MESSAGE = 'MeshMonitor {VERSION} online for {DURATION} — {CONTACTCOUNT} contacts';
const DEFAULT_SCHEDULE = '0 */6 * * *';

const DEFAULTS: AutoAnnounceSettings = {
  enabled: false,
  intervalHours: 6,
  message: DEFAULT_MESSAGE,
  channelIndexes: [0],
  splitLongMessages: false,
  announceOnStart: false,
  useSchedule: false,
  schedule: DEFAULT_SCHEDULE,
  advertEnabled: false,
  advertDelaySeconds: 30,
  advertMode: DEFAULT_MESHCORE_ADVERT_MODE,
  scopeMode: 'inherit',
  scopeName: '',
  senderName: '',
};

const TOKENS = MESHCORE_AUTOMATION_TOKENS;

const arraysEqual = (a: number[], b: number[]): boolean => {
  if (a.length !== b.length) return false;
  const aSorted = [...a].sort((x, y) => x - y);
  const bSorted = [...b].sort((x, y) => x - y);
  return aSorted.every((v, i) => v === bSorted[i]);
};

export const MeshCoreAutoAnnounceSection: React.FC<MeshCoreAutoAnnounceSectionProps> = ({ baseUrl, sourceId, receiveOnly = false }) => {
  const { t } = useTranslation();
  const csrfFetch = useCsrfFetch();
  const { showToast } = useToast();
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('automation', 'write');

  const [settings, setSettings] = useState<AutoAnnounceSettings>(DEFAULTS);
  const [initial, setInitial] = useState<AutoAnnounceSettings>(DEFAULTS);
  const [channels, setChannels] = useState<MeshCoreChannelRow[]>([]);
  const [hasChanges, setHasChanges] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [scheduleError, setScheduleError] = useState<string | null>(null);
  const [preview, setPreview] = useState<string>('');
  const [isSendingNow, setIsSendingNow] = useState(false);
  const [lastRunAt, setLastRunAt] = useState<number | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Load settings
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await csrfFetch(`${baseUrl}/api/sources/${sourceId}/meshcore/automation/announce`);
        if (!res.ok) return;
        const json = await res.json();
        if (cancelled || !json.success || !json.data) return;
        const s: AutoAnnounceSettings = {
          enabled: !!json.data.enabled,
          intervalHours: typeof json.data.intervalHours === 'number' ? json.data.intervalHours : 6,
          message: json.data.message || DEFAULT_MESSAGE,
          channelIndexes: Array.isArray(json.data.channelIndexes) ? json.data.channelIndexes : [0],
          splitLongMessages: !!json.data.splitLongMessages,
          announceOnStart: !!json.data.announceOnStart,
          useSchedule: !!json.data.useSchedule,
          schedule: json.data.schedule || DEFAULT_SCHEDULE,
          advertEnabled: !!json.data.advertEnabled,
          advertDelaySeconds: typeof json.data.advertDelaySeconds === 'number' ? json.data.advertDelaySeconds : 30,
          // An older server omits advertMode; its enabled bursts flood.
          advertMode: isMeshCoreAdvertMode(json.data.advertMode)
            ? json.data.advertMode
            : (json.data.advertEnabled ? 'flood' : DEFAULT_MESHCORE_ADVERT_MODE),
          scopeMode: (json.data.scopeMode as ScopeMode) || 'inherit',
          scopeName: json.data.scopeName || '',
          senderName: json.data.senderName || '',
        };
        setSettings(s);
        setInitial(s);
        setLastRunAt(typeof json.data.lastRunAt === 'number' ? json.data.lastRunAt : null);
        setLoaded(true);
      } catch {
        // keep defaults
      }
    })();
    return () => { cancelled = true; };
  }, [baseUrl, sourceId, csrfFetch]);

  // Load channels
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await csrfFetch(
          `${baseUrl}/api/channels/all?sourceId=${encodeURIComponent(sourceId)}`,
        );
        if (!res.ok) return;
        const raw = await res.json();
        if (cancelled) return;
        const rows: MeshCoreChannelRow[] = Array.isArray(raw)
          ? raw
              .filter((c: any) => typeof c?.id === 'number')
              .map((c: any) => ({ id: c.id as number, name: String(c.name ?? '') }))
              .sort((a, b) => a.id - b.id)
          : [];
        setChannels(rows);
      } catch {
        // ignore
      }
    })();
    return () => { cancelled = true; };
  }, [baseUrl, sourceId, csrfFetch]);

  // Live preview (debounced)
  useEffect(() => {
    let cancelled = false;
    const handle = setTimeout(async () => {
      try {
        const url = `${baseUrl}/api/sources/${sourceId}/meshcore/automation/announce/preview?message=${encodeURIComponent(settings.message)}`;
        const res = await csrfFetch(url);
        if (!res.ok || cancelled) return;
        const json = await res.json();
        if (!cancelled && json.success) setPreview(json.preview || '');
      } catch {
        // leave previous preview
      }
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  }, [settings.message, baseUrl, sourceId, csrfFetch]);

  // Detect changes
  useEffect(() => {
    if (!loaded) return;
    setHasChanges(
      settings.enabled !== initial.enabled ||
      settings.intervalHours !== initial.intervalHours ||
      settings.message !== initial.message ||
      !arraysEqual(settings.channelIndexes, initial.channelIndexes) ||
      settings.splitLongMessages !== initial.splitLongMessages ||
      settings.announceOnStart !== initial.announceOnStart ||
      settings.useSchedule !== initial.useSchedule ||
      settings.schedule !== initial.schedule ||
      settings.advertEnabled !== initial.advertEnabled ||
      settings.advertDelaySeconds !== initial.advertDelaySeconds ||
      settings.advertMode !== initial.advertMode ||
      settings.scopeMode !== initial.scopeMode ||
      settings.scopeName !== initial.scopeName ||
      settings.senderName !== initial.senderName,
    );
  }, [settings, initial, loaded]);

  // Validate cron when in schedule mode
  useEffect(() => {
    if (!settings.useSchedule) {
      setScheduleError(null);
      return;
    }
    const valid = isValidCron(settings.schedule, { seconds: false, alias: true, allowBlankDay: true });
    setScheduleError(valid ? null : t('meshcore.automation.announce.invalid_cron', 'Invalid cron expression'));
  }, [settings.useSchedule, settings.schedule, t]);

  const handleSave = useCallback(async () => {
    if (settings.useSchedule && !isValidCron(settings.schedule, { seconds: false, alias: true, allowBlankDay: true })) {
      showToast(t('meshcore.automation.announce.invalid_cron', 'Invalid cron expression'), 'error');
      return;
    }
    setIsSaving(true);
    try {
      const res = await csrfFetch(
        `${baseUrl}/api/sources/${sourceId}/meshcore/automation/announce`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            enabled: settings.enabled,
            intervalHours: settings.intervalHours,
            message: settings.message,
            channelIndexes: settings.channelIndexes,
            splitLongMessages: settings.splitLongMessages,
            announceOnStart: settings.announceOnStart,
            useSchedule: settings.useSchedule,
            schedule: settings.schedule,
            advertEnabled: settings.advertEnabled,
            advertDelaySeconds: settings.advertDelaySeconds,
            advertMode: settings.advertMode,
            scopeMode: settings.scopeMode,
            scopeName: settings.scopeName,
            senderName: settings.senderName,
          }),
        },
      );
      if (!res.ok) {
        if (res.status === 403) {
          showToast(t('automation.insufficient_permissions', 'Insufficient permissions'), 'error');
          return;
        }
        throw new Error(`Server returned ${res.status}`);
      }
      const json = await res.json();
      setInitial(settings);
      setHasChanges(false);
      if (typeof json?.data?.lastRunAt === 'number') setLastRunAt(json.data.lastRunAt);
      showToast(t('automation.settings_saved', 'Settings saved'), 'success');
    } catch (err) {
      console.error('Failed to save MeshCore auto-announce settings:', err);
      showToast(t('automation.settings_save_failed', 'Failed to save settings'), 'error');
    } finally {
      setIsSaving(false);
    }
  }, [settings, baseUrl, sourceId, csrfFetch, showToast, t]);

  const handleDismiss = useCallback(() => {
    setSettings(initial);
    setHasChanges(false);
  }, [initial]);

  const numberScope = useNumberInputScope();
  useSaveBar({
    numberScope,
    id: 'meshcore-auto-announce',
    sectionName: t('meshcore.automation.announce.title', 'Auto-Announce'),
    hasChanges,
    isSaving,
    onSave: handleSave,
    onDismiss: handleDismiss,
  });

  const update = <K extends keyof AutoAnnounceSettings>(key: K, value: AutoAnnounceSettings[K]) => {
    setSettings(prev => ({ ...prev, [key]: value }));
  };

  const insertToken = (token: string) => {
    const ta = textareaRef.current;
    const { text, caret } = insertTokenAtSelection(
      settings.message,
      token,
      ta ? { start: ta.selectionStart, end: ta.selectionEnd } : null,
    );
    update('message', text);
    if (!ta) return;
    // Restore caret after the inserted token on next paint
    requestAnimationFrame(() => {
      ta.focus();
      ta.setSelectionRange(caret, caret);
    });
  };

  const sendNow = useCallback(async () => {
    setIsSendingNow(true);
    try {
      const res = await csrfFetch(
        `${baseUrl}/api/sources/${sourceId}/meshcore/automation/announce/send`,
        { method: 'POST' },
      );
      if (!res.ok) {
        if (res.status === 403) {
          showToast(t('automation.insufficient_permissions', 'Insufficient permissions'), 'error');
          return;
        }
        const errBody = await res.json().catch(() => null);
        if (isTxDisabledBody(res.status, errBody)) {
          showToast(
            t('meshcore.receive_only.blocked_toast', 'Receive-only mode is on for this MeshCore source — nothing was sent.'),
            'warning',
          );
          return;
        }
        throw new Error(`Server returned ${res.status}`);
      }
      const json = await res.json();
      if (typeof json?.data?.lastRunAt === 'number') setLastRunAt(json.data.lastRunAt);
      showToast(t('meshcore.automation.announce.sent', 'Announcement sent'), 'success');
    } catch (err) {
      console.error('Failed to send MeshCore announcement:', err);
      showToast(t('meshcore.automation.announce.send_failed', 'Failed to send announcement'), 'error');
    } finally {
      setIsSendingNow(false);
    }
  }, [baseUrl, sourceId, csrfFetch, showToast, t]);

  const disabled = !settings.enabled;
  const sendNowDisabled = !canWrite || isSendingNow || channels.length === 0 || settings.channelIndexes.length === 0;

  const channelLabel = useMemo(() => {
    const sel = settings.channelIndexes
      .map(idx => channels.find(c => c.id === idx)?.name || `#${idx}`)
      .join(', ');
    return sel || t('meshcore.automation.announce.no_channels_selected', '(no channels selected)');
  }, [channels, settings.channelIndexes, t]);

  return (
    <NumberInputScope scope={numberScope}>
    <>
      <ConfigSection
        title={t('meshcore.automation.announce.title', 'Auto-Announce')}
        notice={<AutomationEngineNote />}
        enabled={settings.enabled}
        onEnabledChange={(v) => update('enabled', v)}
        enableLabel={t('meshcore.automation.announce.title', 'Auto-Announce')}
        docsUrl="https://meshmonitor.org/features/meshcore#auto-announce"
        canWrite={canWrite}
        receiveOnly={receiveOnly}
        receiveOnlyNote={meshCoreReceiveOnlyText(t)}
        description={t(
          'meshcore.automation.announce.description',
          'Periodically send a status message to one or more MeshCore channels. Supports interval-based or cron scheduling and an optional advert burst.',
        )}
        headerActions={
          <button
            onClick={sendNow}
            disabled={sendNowDisabled || receiveOnly}
            title={receiveOnly ? t('meshcore.receive_only.control_tooltip', 'Receive-only mode is on for this MeshCore source. Turn it off in MeshCore Settings to use this.') : undefined}
            className="meshcore-btn meshcore-btn-primary meshcore-send-now"
          >
            {isSendingNow
              ? t('meshcore.automation.announce.sending', 'Sending…')
              : t('meshcore.automation.announce.send_now', 'Send Now')}
          </button>
        }
      >
        <ConfigGroup name="when" title={t('automation.group.when', 'When')}>
        {/* On-start announcement */}
        <div className="setting-item">
          <label style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '0.5rem' }}>
            <input
              type="checkbox"
              checked={settings.announceOnStart}
              onChange={(e) => update('announceOnStart', e.target.checked)}
              disabled={disabled || !canWrite}
              style={{ width: 'auto', margin: 0 }}
            />
            <span style={{ fontWeight: 'bold' }}>
              {t('meshcore.automation.announce.on_start', 'Announce on connection')}
            </span>
          </label>
          <div style={{ marginTop: '0.25rem', marginLeft: '1.75rem', fontSize: '0.85rem', color: 'var(--color-text-subtle)' }}>
            {t(
              'meshcore.automation.announce.on_start_description',
              'Fire a single announcement immediately whenever this source reconnects.',
            )}
          </div>
        </div>

        {/* Schedule type toggle */}
        <div className="setting-item">
          <label style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '0.5rem' }}>
            <input
              type="checkbox"
              checked={settings.useSchedule}
              onChange={(e) => update('useSchedule', e.target.checked)}
              disabled={disabled || !canWrite}
              style={{ width: 'auto', margin: 0 }}
            />
            <span style={{ fontWeight: 'bold' }}>
              {t('automation.auto_announce.scheduled_sends', 'Use Cron Schedule')}
            </span>
          </label>
          <div style={{ marginTop: '0.25rem', marginLeft: '1.75rem', fontSize: '0.85rem', color: 'var(--color-text-subtle)' }}>
            {t(
              'meshcore.automation.announce.use_schedule_description',
              'When unchecked, the announcement runs every N hours. When checked, it follows a standard 5-field cron expression.',
            )}
          </div>
        </div>

        {/* Interval vs schedule */}
        {!settings.useSchedule ? (
          <div className="setting-item">
            <label htmlFor="meshcoreAnnounceInterval">
              {t('automation.auto_announce.interval', 'Announcement Interval (hours)')}
            </label>
            <NumberInput
              id="meshcoreAnnounceInterval"
              value={settings.intervalHours}
              onChange={(v) => update('intervalHours', v)}
              min={1}
              max={168}
              integer
              disabled={disabled || !canWrite}
              className="setting-input"
              style={{ width: '120px' }}
            />
          </div>
        ) : (
          <div className="setting-item">
            <label htmlFor="meshcoreAnnounceSchedule">
              {t('automation.auto_announce.cron_expression', 'Cron Expression')}
              <span className="setting-description">
                {t('automation.auto_announce.cron_expression_description', 'Schedule format: minute hour day month weekday.')}
              </span>
              <ScheduleTimezoneHint />
            </label>
            <input
              id="meshcoreAnnounceSchedule"
              type="text"
              value={settings.schedule}
              onChange={(e) => update('schedule', e.target.value)}
              placeholder={DEFAULT_SCHEDULE}
              disabled={disabled || !canWrite}
              className="setting-input"
              style={{ fontFamily: 'monospace', width: '260px' }}
            />
            {scheduleError && (
              <div style={{ marginTop: '0.25rem', fontSize: '0.85rem', color: 'var(--color-error)' }}>
                {scheduleError}
              </div>
            )}
          </div>
        )}
        </ConfigGroup>

        <ConfigGroup name="where" title={t('automation.group.where', 'Where')}>
        {/* Channel selection */}
        <div className="setting-item">
          <label>
            {t('automation.auto_announce.broadcast_channel', 'Broadcast Channels')}
            <span className="setting-description">
              {t(
                'meshcore.automation.announce.channels_description',
                'The announcement is broadcast to every selected channel each run.',
              )}{' '}
              <em>{channelLabel}</em>
            </span>
          </label>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginTop: '0.5rem' }}>
            {channels.length === 0 && (
              <div style={{ fontSize: '0.85rem', color: 'var(--color-text-subtle)' }}>
                {t('meshcore.automation.announce.no_channels', 'No channels loaded yet.')}
              </div>
            )}
            {channels.map((channel) => (
              <div key={channel.id} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <input
                  type="checkbox"
                  id={`meshcoreAnnounceChannel${channel.id}`}
                  checked={settings.channelIndexes.includes(channel.id)}
                  onChange={(e) => {
                    if (e.target.checked) {
                      update('channelIndexes', [...settings.channelIndexes, channel.id]);
                    } else {
                      update('channelIndexes', settings.channelIndexes.filter((c) => c !== channel.id));
                    }
                  }}
                  disabled={disabled || !canWrite}
                  style={{ width: 'auto', margin: 0 }}
                />
                <label htmlFor={`meshcoreAnnounceChannel${channel.id}`} style={{ margin: 0 }}>
                  {channel.name || `Channel ${channel.id}`}
                </label>
              </div>
            ))}
          </div>
        </div>

        {/* Long announcements (#6316): truncate (default) or split into up to 3 sends. */}
        <div className="setting-item">
          <label>{t('meshcore.automation.announce.split_label', 'Long Announcements')}</label>
          <SplitLongMessagesField
            id="meshcoreAutoAnnounceSplitLongMessages"
            checked={settings.splitLongMessages}
            onChange={(v) => update('splitLongMessages', v)}
            disabled={disabled || !canWrite}
            perTargetCount={settings.channelIndexes.length}
          />
        </div>

        {/* MeshCore scope/region for the announcement (#3833) */}
        <div className="setting-item">
          <label>
            {t('meshcore.automation.announce.scope_label', 'Scope')}
            <span className="setting-description">
              {t(
                'meshcore.automation.announce.scope_description',
                'Region the announcement floods to. Inherit uses each channel\'s configured scope or the source default.',
              )}
            </span>
          </label>
          <div style={{ marginTop: '0.5rem' }}>
            <ScopeSelectField
              baseUrl={baseUrl}
              sourceId={sourceId}
              idPrefix="announce"
              value={{ scopeMode: settings.scopeMode, scopeName: settings.scopeName }}
              onChange={(v) => setSettings((s) => ({ ...s, scopeMode: v.scopeMode ?? 'inherit', scopeName: v.scopeName ?? '' }))}
            />
          </div>
          <div style={{ marginTop: '0.5rem' }}>
            <SenderNameField
              baseUrl={baseUrl}
              sourceId={sourceId}
              idPrefix="announce"
              value={settings.senderName}
              onChange={(name) => setSettings((s) => ({ ...s, senderName: name ?? '' }))}
            />
          </div>
        </div>
        </ConfigGroup>

        <ConfigGroup name="message" title={t('automation.group.message', 'Message')}>
        {/* Message template */}
        <div className="setting-item">
          <label htmlFor="meshcoreAnnounceMessage">
            {t('automation.auto_announce.message_label', 'Announcement Message')}
            <span className="setting-description" style={{ display: 'block', marginTop: '0.25rem' }}>
              {t('meshcore.automation.announce.tokens_hint', 'Insert a token below, or see the reference at the top of this page.')}
            </span>
          </label>
          <textarea
            id="meshcoreAnnounceMessage"
            ref={textareaRef}
            value={settings.message}
            onChange={(e) => update('message', e.target.value)}
            disabled={disabled || !canWrite}
            className="setting-input"
            rows={3}
            style={{ fontFamily: 'monospace', resize: 'vertical', minHeight: '60px' }}
          />
          <TokenInsertButtons
            tokens={TOKENS}
            onInsert={insertToken}
            disabled={disabled || !canWrite}
          />
          <div style={{ marginTop: '0.5rem' }}>
            <label style={{ fontSize: '0.9rem', color: 'var(--color-text-subtle)' }}>
              {t('automation.auto_announce.sample_preview', 'Live Preview')}:
            </label>
            <div style={{
              marginTop: '0.25rem',
              padding: '0.5rem',
              background: 'var(--color-bg)',
              border: '1px solid var(--color-accent)',
              borderRadius: '4px',
              fontFamily: 'monospace',
              fontSize: '0.9rem',
              color: 'var(--color-text)',
              minHeight: '1.5rem',
            }}>
              {preview || settings.message}
            </div>
          </div>
        </div>
        </ConfigGroup>

        <ConfigGroup name="extras" title={t('automation.group.extras', 'Extras')}>
        {/* Advert burst */}
        <div className="setting-item">
          <label style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '0.5rem' }}>
            <input
              type="checkbox"
              checked={settings.advertEnabled}
              onChange={(e) => update('advertEnabled', e.target.checked)}
              disabled={disabled || !canWrite}
              style={{ width: 'auto', margin: 0 }}
            />
            <span style={{ fontWeight: 'bold' }}>
              {t('meshcore.automation.announce.advert_enabled', 'Send advert after each announcement')}
            </span>
          </label>
          <div style={{ marginTop: '0.25rem', marginLeft: '1.75rem', fontSize: '0.85rem', color: 'var(--color-text-subtle)' }}>
            {t(
              'meshcore.automation.announce.advert_description',
              'Fire a MeshCore advert N seconds after each announcement so neighbours rediscover this node.',
            )}
          </div>
          {settings.advertEnabled && (
            <div style={{ marginTop: '0.5rem', marginLeft: '1.75rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <NumberInput
                value={settings.advertDelaySeconds}
                onChange={(v) => update('advertDelaySeconds', v)}
                min={0}
                max={600}
                integer
                disabled={disabled || !canWrite}
                style={{ width: '100px', padding: '2px 4px' }}
              />
              <span style={{ fontSize: '0.85rem', color: 'var(--color-text-subtle)' }}>
                {t('meshcore.automation.announce.advert_delay', 'seconds delay (0–600)')}
              </span>
            </div>
          )}
          {settings.advertEnabled && (
            <div style={{ marginTop: '0.5rem', marginLeft: '1.75rem' }}>
              <MeshCoreAdvertModeField
                value={settings.advertMode}
                onChange={(mode) => update('advertMode', mode)}
                disabled={disabled || !canWrite}
              />
            </div>
          )}
        </div>

        {lastRunAt && (
          <p style={{ fontSize: '0.85rem', color: 'var(--color-text-subtle)', marginTop: '1rem' }}>
            {t('automation.auto_announce.last_announcement', 'Last Announcement')}:{' '}
            {new Date(lastRunAt).toLocaleString()}
          </p>
        )}
        </ConfigGroup>
      </ConfigSection>
    </>
    </NumberInputScope>
  );
};

export default MeshCoreAutoAnnounceSection;
