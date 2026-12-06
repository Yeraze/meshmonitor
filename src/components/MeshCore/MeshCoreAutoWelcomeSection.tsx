import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useCsrfFetch } from '../../hooks/useCsrfFetch';
import { useToast } from '../ToastContainer';
import { useAuth } from '../../contexts/AuthContext';
import { useSaveBar } from '../../hooks/useSaveBar';
import { NumberInput } from '../common/NumberInput';
import { NumberInputScope } from '../common/NumberInputScope';
import { useNumberInputScope } from '../common/numberInputScopeContext';
import { ConfigSection } from '../shared/config/ConfigSection';
import { AutomationMessageField } from '../shared/automation/AutomationMessageField';
import {
  MESHCORE_MAX_MESSAGE_BYTES_CHANNEL_WORST_CASE,
  MESHCORE_MAX_MESSAGE_BYTES_DM,
  MESHCORE_MAX_NODE_NAME_BYTES,
} from '../../utils/meshcoreMessageLimits';
import styles from './MeshCoreAutoWelcomeSection.module.css';

/**
 * MeshCore Auto Welcome (#6224). Parity with the Meshtastic AutoWelcomeSection:
 * greet a genuinely-new, named contact once. It TRANSMITS — a DM to a brand-new
 * node usually floods — so the hourly cap, hop gate and welcome-once guarantee
 * are load-bearing. Event-driven (no scheduler / no "run now").
 */
interface Props {
  baseUrl: string;
  sourceId: string;
}

interface AutoWelcomeSettings {
  enabled: boolean;
  message: string;
  /** 'dm', 'channel' (post to channelNames), or a legacy saved channel index. */
  target: string;
  channelNames: string[];
  waitForName: boolean;
  maxHops: number;
  delaySeconds: number;
  maxPerHour: number;
  advertBeforeWelcome: boolean;
  advertWaitSeconds: number;
}

interface ChannelOption {
  id: number;
  name: string;
}

/** A target saved before #6739 as a bare channel index. */
const isLegacyIndexTarget = (target: string) => /^\d+$/.test(target);

/** Order-blind comparison, so unticking and re-ticking a box is not a change. */
const sameNameSet = (a: string[], b: string[]) => {
  const sa = new Set(a);
  const sb = new Set(b);
  return sa.size === sb.size && [...sa].every((n) => sb.has(n));
};

/** {NAME} expands to the new node's name, at most 31 bytes: count the worst case (#6702). */
const WORST_CASE_NAME = 'x'.repeat(MESHCORE_MAX_NODE_NAME_BYTES);

const DEFAULTS: AutoWelcomeSettings = {
  enabled: false,
  message: 'Welcome {NAME} to the mesh!',
  target: 'dm',
  waitForName: true,
  maxHops: 3,
  delaySeconds: 10,
  maxPerHour: 6,
  channelNames: [],
  advertBeforeWelcome: true,
  advertWaitSeconds: 60,
};

export const MeshCoreAutoWelcomeSection: React.FC<Props> = ({ baseUrl, sourceId }) => {
  const { t } = useTranslation();
  const csrfFetch = useCsrfFetch();
  const { showToast } = useToast();
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('automation', 'write');

  const [settings, setSettings] = useState<AutoWelcomeSettings>(DEFAULTS);
  const [initial, setInitial] = useState<AutoWelcomeSettings>(DEFAULTS);
  const [isSaving, setIsSaving] = useState(false);
  const [channels, setChannels] = useState<ChannelOption[]>([]);
  const loadedRef = useRef(false);
  const url = `${baseUrl}/api/sources/${sourceId}/meshcore/automation/auto-welcome`;

  const fetchData = useCallback(async () => {
    try {
      const res = await csrfFetch(url);
      if (!res.ok) return;
      const json = await res.json();
      const data = json?.data;
      if (!data?.settings || loadedRef.current) return;
      const s: AutoWelcomeSettings = { ...DEFAULTS, ...data.settings };
      setSettings(s);
      setInitial(s);
      loadedRef.current = true;
    } catch {
      // ignore; keep defaults
    }
  }, [csrfFetch, url]);

  useEffect(() => {
    loadedRef.current = false;
    void fetchData();
  }, [fetchData]);

  // This source's named channel slots, for the channel tick boxes (#6739).
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await csrfFetch(`${baseUrl}/api/channels/all?sourceId=${encodeURIComponent(sourceId)}`);
        if (!res.ok) return;
        const raw: unknown = await res.json();
        if (cancelled || !Array.isArray(raw)) return;
        const rows = raw
          .filter((c): c is { id: number; name?: unknown; readOnly?: unknown } =>
            typeof c === 'object' && c !== null && typeof (c as { id?: unknown }).id === 'number')
          // readOnly rows are other sources' keys with no slot here: nothing to post to.
          .filter((c) => c.readOnly !== true)
          .map((c) => ({ id: c.id, name: String(c.name ?? '').trim() }))
          .filter((c) => c.name !== '')
          .sort((a, b) => a.id - b.id);
        setChannels(rows);
      } catch {
        // ignore; the list stays empty
      }
    })();
    return () => { cancelled = true; };
  }, [baseUrl, sourceId, csrfFetch]);

  const hasChanges =
    settings.enabled !== initial.enabled ||
    settings.message !== initial.message ||
    settings.target !== initial.target ||
    !sameNameSet(settings.channelNames, initial.channelNames) ||
    settings.waitForName !== initial.waitForName ||
    settings.maxHops !== initial.maxHops ||
    settings.delaySeconds !== initial.delaySeconds ||
    settings.maxPerHour !== initial.maxPerHour ||
    settings.advertBeforeWelcome !== initial.advertBeforeWelcome ||
    settings.advertWaitSeconds !== initial.advertWaitSeconds;

  const handleSave = useCallback(async () => {
    setIsSaving(true);
    try {
      const res = await csrfFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled: settings.enabled,
          message: settings.message,
          target: settings.target,
          channelNames: settings.channelNames,
          waitForName: settings.waitForName,
          maxHops: settings.maxHops,
          delaySeconds: settings.delaySeconds,
          maxPerHour: settings.maxPerHour,
          advertBeforeWelcome: settings.advertBeforeWelcome,
          advertWaitSeconds: settings.advertWaitSeconds,
        }),
      });
      if (!res.ok) {
        if (res.status === 403) {
          showToast(t('automation.insufficient_permissions', 'Insufficient permissions'), 'error');
          return;
        }
        const body = await res.json().catch(() => null);
        showToast(body?.error || t('automation.settings_save_failed', 'Failed to save settings'), 'error');
        return;
      }
      setInitial(settings);
      showToast(t('meshcore.automation.auto_welcome.saved', 'Auto Welcome settings saved'), 'success');
    } catch (err) {
      console.error('Failed to save MeshCore auto-welcome settings:', err);
      showToast(t('automation.settings_save_failed', 'Failed to save settings'), 'error');
    } finally {
      setIsSaving(false);
    }
  }, [settings, url, csrfFetch, showToast, t]);

  const handleDismiss = useCallback(() => setSettings(initial), [initial]);

  const numberScope = useNumberInputScope();
  useSaveBar({
    numberScope,
    id: 'meshcore-auto-welcome',
    sectionName: t('meshcore.automation.auto_welcome.title', 'Auto Welcome'),
    hasChanges,
    isSaving,
    onSave: handleSave,
    onDismiss: handleDismiss,
  });

  const update = <K extends keyof AutoWelcomeSettings>(key: K, value: AutoWelcomeSettings[K]) => {
    setSettings((prev) => ({ ...prev, [key]: value }));
  };

  const disabled = !settings.enabled || !canWrite;
  const targetMode = settings.target === 'dm' ? 'dm' : 'channel';

  // A legacy index target shows as the channel now in that slot; the first
  // tick-box change rewrites it as names.
  const legacyName = isLegacyIndexTarget(settings.target)
    ? channels.find((c) => c.id === Number(settings.target))?.name
    : undefined;
  const selectedNames = isLegacyIndexTarget(settings.target)
    ? (legacyName ? [legacyName] : [])
    : settings.channelNames;
  // Saved names no slot carries now: listed so they can be unticked.
  const missingNames = selectedNames.filter((n) => !channels.some((c) => c.name === n));
  // Missing names are skipped at send time and use no cap slot.
  const resolvedCount = selectedNames.length - missingNames.length;

  const toggleChannel = (name: string, checked: boolean) => {
    const next = checked
      ? [...selectedNames.filter((n) => n !== name), name]
      : selectedNames.filter((n) => n !== name);
    setSettings((prev) => ({ ...prev, target: 'channel', channelNames: next }));
  };

  return (
    <NumberInputScope scope={numberScope}>
      <ConfigSection
        title={t('meshcore.automation.auto_welcome.title', 'Auto Welcome')}
        enabled={settings.enabled}
        onEnabledChange={(v) => update('enabled', v)}
        enableLabel={t('meshcore.automation.auto_welcome.title', 'Auto Welcome')}
        docsUrl="https://meshmonitor.org/features/automation#auto-welcome"
        canWrite={canWrite}
        description={t(
          'meshcore.automation.auto_welcome.description',
          'Greet each newly discovered node once with a short message. A DM to a brand-new node usually floods the mesh (no known path yet), so an hourly cap and a hop limit keep it in check. Each node is welcomed only once.',
        )}
      >
        <div className="setting-item">
          <label htmlFor="mcWelcomeMessage">
            {t('meshcore.automation.auto_welcome.message', 'Welcome message')}
            <span className="setting-description">
              {t('meshcore.automation.auto_welcome.message_description', 'Use {NAME} for the new node’s name. Keep it short — one LoRa packet.')}
            </span>
          </label>
          <AutomationMessageField
            id="mcWelcomeMessage"
            value={settings.message}
            onChange={(v) => update('message', v)}
            disabled={disabled}
            maxBytes={targetMode === 'dm' ? MESHCORE_MAX_MESSAGE_BYTES_DM : MESHCORE_MAX_MESSAGE_BYTES_CHANNEL_WORST_CASE}
            countText={settings.message.replace(/\{name\}/gi, WORST_CASE_NAME)}
            countNote={targetMode === 'dm'
              ? t('meshcore.automation.auto_welcome.bytes_note_dm', '{NAME} counted at 31 bytes')
              : t('meshcore.automation.auto_welcome.bytes_note_channel', '{NAME} counted at 31 bytes; a channel post also carries your node name')}
          />
        </div>

        <div className="setting-item">
          <label htmlFor="mcWelcomeTargetMode">
            {t('meshcore.automation.auto_welcome.target', 'Send as')}
            <span className="setting-description">
              {t('meshcore.automation.auto_welcome.target_description', 'A direct message reaches only the new node; a channel post greets it publicly.')}
            </span>
          </label>
          <select
            id="mcWelcomeTargetMode"
            className="setting-input"
            value={targetMode}
            onChange={(e) => update('target', e.target.value === 'dm' ? 'dm' : 'channel')}
            disabled={disabled}
          >
            <option value="dm">{t('meshcore.automation.auto_welcome.target_dm', 'Direct message to the new node')}</option>
            <option value="channel">{t('meshcore.automation.auto_welcome.target_channel', 'Channel post')}</option>
          </select>
        </div>

        {targetMode === 'channel' && (
          <div className="setting-item">
            <label>
              {t('meshcore.automation.auto_welcome.channels', 'Channels')}
              <span className="setting-description">
                {t(
                  'meshcore.automation.auto_welcome.channels_description',
                  'Post the welcome on each ticked channel. Channels are saved by name, so a reorder on the node still posts to the right one. Each channel counts as one welcome against the hourly cap.',
                )}
              </span>
            </label>
            <div className={styles.channelList}>
              {channels.length === 0 && missingNames.length === 0 && (
                <div className={styles.empty}>
                  {t('meshcore.automation.auto_welcome.no_channels', 'No named channels on this node yet.')}
                </div>
              )}
              {channels.map((channel) => (
                <div key={channel.id} className={styles.channelRow}>
                  <input
                    type="checkbox"
                    id={`mcWelcomeChannel${channel.id}`}
                    checked={selectedNames.includes(channel.name)}
                    onChange={(e) => toggleChannel(channel.name, e.target.checked)}
                    disabled={disabled}
                  />
                  <label htmlFor={`mcWelcomeChannel${channel.id}`}>
                    {`${channel.id} · ${channel.name}`}
                  </label>
                </div>
              ))}
              {missingNames.map((name) => (
                <div key={`missing-${name}`} className={styles.channelRow}>
                  <input
                    type="checkbox"
                    id={`mcWelcomeChannelMissing-${name}`}
                    checked
                    onChange={(e) => toggleChannel(name, e.target.checked)}
                    disabled={disabled}
                  />
                  <label htmlFor={`mcWelcomeChannelMissing-${name}`} className={styles.warning}>
                    {t('meshcore.automation.auto_welcome.channel_missing', '{{name}} (not on this node; skipped)', { name })}
                  </label>
                </div>
              ))}
            </div>
            {resolvedCount > settings.maxPerHour && (
              <div className={styles.capWarning} role="alert">
                {t(
                  'meshcore.automation.auto_welcome.channels_over_cap',
                  '{{count}} channels are ticked but Max welcomes per hour is {{max}}. Each channel counts as one welcome, so no welcome can go out until you raise the cap or untick channels.',
                  { count: resolvedCount, max: settings.maxPerHour },
                )}
              </div>
            )}
          </div>
        )}

        <div className="setting-item">
          <label htmlFor="mcWelcomeWaitForName" className="setting-checkbox-label">
            <input
              id="mcWelcomeWaitForName"
              type="checkbox"
              checked={settings.waitForName}
              onChange={(e) => update('waitForName', e.target.checked)}
              disabled={disabled}
            />
            {t('meshcore.automation.auto_welcome.wait_for_name', 'Wait for the node’s name before greeting')}
            <span className="setting-description">
              {t('meshcore.automation.auto_welcome.wait_for_name_description', 'MeshCore often reports a new node before its name arrives. Leave on to avoid greeting an unnamed node.')}
            </span>
          </label>
        </div>

        <div className="setting-item">
          <label htmlFor="mcWelcomeMaxPerHour">
            {t('meshcore.automation.auto_welcome.max_per_hour', 'Max welcomes per hour')}
            <span className="setting-description">
              {t('meshcore.automation.auto_welcome.max_per_hour_description', 'A safety cap. Welcomes beyond this are dropped, not queued, so a burst of new nodes can’t flood the mesh (1–60).')}
            </span>
          </label>
          <NumberInput
            id="mcWelcomeMaxPerHour"
            min={1}
            max={60}
            integer
            value={settings.maxPerHour}
            onChange={(v) => update('maxPerHour', v)}
            disabled={disabled}
            className="setting-input"
          />
        </div>

        <div className="setting-item">
          <label htmlFor="mcWelcomeMaxHops">
            {t('meshcore.automation.auto_welcome.max_hops', 'Maximum hops')}
            <span className="setting-description">
              {t('meshcore.automation.auto_welcome.max_hops_description', 'Skip a node farther than this many hops. A node with no known path is still greeted (0–7).')}
            </span>
          </label>
          <NumberInput
            id="mcWelcomeMaxHops"
            min={0}
            max={7}
            integer
            value={settings.maxHops}
            onChange={(v) => update('maxHops', v)}
            disabled={disabled}
            className="setting-input"
          />
        </div>

        <div className="setting-item">
          <label htmlFor="mcWelcomeDelay">
            {t('meshcore.automation.auto_welcome.delay', 'Pre-send delay (seconds)')}
            <span className="setting-description">
              {t('meshcore.automation.auto_welcome.delay_description', 'Wait this long after discovery so the new node settles into receive mode before the greeting (0–600).')}
            </span>
          </label>
          <NumberInput
            id="mcWelcomeDelay"
            min={0}
            max={600}
            integer
            value={settings.delaySeconds}
            onChange={(v) => update('delaySeconds', v)}
            disabled={disabled}
            className="setting-input"
          />
        </div>

        <div className="setting-item">
          <label htmlFor="mcWelcomeAdvert" className="setting-checkbox-label">
            <input
              id="mcWelcomeAdvert"
              type="checkbox"
              checked={settings.advertBeforeWelcome}
              onChange={(e) => update('advertBeforeWelcome', e.target.checked)}
              disabled={disabled}
            />
            {t('meshcore.automation.auto_welcome.advert', 'Send a flood advert before each welcome')}
            <span className="setting-description">
              {t(
                'meshcore.automation.auto_welcome.advert_description',
                'A MeshCore DM is only readable once the new node has stored your contact, so this floods one advert after the pre-send delay, then waits before greeting. Each welcome then costs one mesh-wide flood advert plus the welcome itself; adverts are capped by Max welcomes per hour. The new node still needs auto-add turned on to read a DM: if it adds contacts by hand, use a channel post instead.',
              )}
            </span>
          </label>
        </div>

        {settings.advertBeforeWelcome && (
          <div className="setting-item">
            <label htmlFor="mcWelcomeAdvertWait">
              {t('meshcore.automation.auto_welcome.advert_wait', 'Wait after advert (seconds)')}
              <span className="setting-description">
                {t('meshcore.automation.auto_welcome.advert_wait_description', 'Time for the advert to spread and the new node to store your contact before the welcome goes out (10–300).')}
              </span>
            </label>
            <NumberInput
              id="mcWelcomeAdvertWait"
              min={10}
              max={300}
              integer
              value={settings.advertWaitSeconds}
              onChange={(v) => update('advertWaitSeconds', v)}
              disabled={disabled}
              className="setting-input"
            />
          </div>
        )}
      </ConfigSection>
    </NumberInputScope>
  );
};
