import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useTranslation, Trans } from 'react-i18next';
import api from '../services/api';
import { logger } from '../utils/logger';
import { Channel } from '../types/device';
import { useToast } from './ToastContainer';
import SectionNav from './SectionNav';
import sectionNavLayout from './SectionNav.module.css';
import { NumberInput } from './common/NumberInput';
import { NumberInputScope } from './common/NumberInputScope';
import { useNumberInputScope } from './common/numberInputScopeContext';
import { notificationsNavItems } from './search/configSections';
import { useSource } from '../contexts/SourceContext';
import {
  reconcileMonitoredNodes,
  selectAllMonitoredNodes,
  deselectAllMonitoredNodes,
} from './monitoredNodes';
import { UiIcon } from './icons';
import NotificationFormatSection from './NotificationFormatSection';
import NotificationScopePanel from './NotificationScopePanel';
import styles from './NotificationsTab.module.css';
import { defaultNotificationPreferences } from '../utils/notificationDefaults';
import { notificationCapabilities, loadNotificationChannels } from '../utils/notificationCapabilities';
import { NEW_NODE_LEARN_HOURS, NEW_NODE_CAP_PER_HOUR } from '../utils/newNodeAlertLimits';

type StatusTone = 'info' | 'success' | 'warning' | 'error';
interface StatusFeedback {
  message: string;
  tone: StatusTone;
}

const StatusIcon: React.FC<{ tone: StatusTone }> = ({ tone }) => (
  <UiIcon name={tone === 'success' ? 'check' : tone === 'warning' ? 'alert' : tone === 'error' ? 'error' : 'info'} size={15} />
);

interface VapidStatus {
  configured: boolean;
  publicKey: string | null;
  subject: string | null;
  subscriptionCount: number;
}

interface NotificationPreferences {
  enableWebPush: boolean;
  enableApprise: boolean;
  enabledChannels: number[];
  enableDirectMessages: boolean;
  notifyOnEmoji: boolean;
  notifyOnMqtt: boolean;
  notifyOnNewNode: boolean;
  notifyOnTraceroute: boolean;
  notifyOnInactiveNode: boolean;
  notifyOnLowBattery: boolean;
  lowBatteryThreshold: number;
  lowBatteryVoltageThreshold: number;
  notifyOnWaypoint: boolean;
  notifyOnMention: boolean;
  notifyOnAutoTrace: boolean;
  waypointRadiusKm: number;
  waypointCenterLat: number | null;
  waypointCenterLon: number | null;
  notifyOnServerEvents: boolean;
  prefixWithNodeName: boolean;
  monitoredNodes: string[];
  whitelist: string[];
  blacklist: string[];
  appriseUrls: string[];
  // #5593: message-notification templates; null = the built-in default.
  messageTitleTemplate: string | null;
  messageBodyTemplate: string | null;
  // #6278: message text length per service; null = the default of 100.
  messageTextMaxPush: number | null;
  messageTextMaxApprise: number | null;
}

// The fields this tab edits. Saves send only these: the server merges them
// onto the stored row, so channel/DM mutes set elsewhere after this tab loaded
// survive a save here.
const EDITED_PREFERENCE_FIELDS: ReadonlyArray<keyof NotificationPreferences> = [
  'enableWebPush',
  'enableApprise',
  'enabledChannels',
  'enableDirectMessages',
  'notifyOnEmoji',
  'notifyOnMqtt',
  'notifyOnNewNode',
  'notifyOnTraceroute',
  'notifyOnInactiveNode',
  'notifyOnLowBattery',
  'lowBatteryThreshold',
  'lowBatteryVoltageThreshold',
  'notifyOnWaypoint',
  'notifyOnMention',
  'notifyOnAutoTrace',
  'waypointRadiusKm',
  'waypointCenterLat',
  'waypointCenterLon',
  'notifyOnServerEvents',
  'prefixWithNodeName',
  'monitoredNodes',
  'whitelist',
  'blacklist',
  'appriseUrls',
  'messageTitleTemplate',
  'messageBodyTemplate',
  'messageTextMaxPush',
  'messageTextMaxApprise',
];

function editedPreferenceFields(prefs: NotificationPreferences): Partial<NotificationPreferences> {
  const out: Partial<NotificationPreferences> = {};
  for (const field of EDITED_PREFERENCE_FIELDS) {
    (out as Record<string, unknown>)[field] = prefs[field];
  }
  return out;
}

interface NotificationsTabProps {
  isAdmin: boolean;
  /** MeshCore device type (1 Companion, 2 Repeater); decides which controls show. */
  meshcoreDeviceType?: number | null;
}

const NotificationsTab: React.FC<NotificationsTabProps> = ({ isAdmin, meshcoreDeviceType }) => {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const { sourceId: currentSourceId, sourceType, sourceName: currentSourceName } = useSource();
  // One capability table decides which controls a source shows (P11 S8):
  // Meshtastic, MeshCore Companion and MeshCore Repeater differ.
  const caps = notificationCapabilities(sourceType, meshcoreDeviceType);
  const isMeshCore = sourceType === 'meshcore';
  const [vapidStatus, setVapidStatus] = useState<VapidStatus | null>(null);
  // Subscribed on THIS source (a push_subscriptions row exists for it), not
  // merely "the browser has a push endpoint" (#5493).
  const [isSubscribed, setIsSubscribed] = useState(false);
  // The browser holds a push endpoint at all (shared by every source).
  const [hasBrowserSubscription, setHasBrowserSubscription] = useState(false);
  // How many OTHER sources this browser's endpoint is subscribed on.
  const [otherSourcesCount, setOtherSourcesCount] = useState(0);
  // Latest source, read after awaits so a slow status reply for the source we
  // just left cannot overwrite the new source's state.
  const currentSourceIdRef = useRef(currentSourceId);
  currentSourceIdRef.current = currentSourceId;
  const [isSubscribing, setIsSubscribing] = useState(false);
  const [notificationPermission, setNotificationPermission] = useState<NotificationPermission>('default');
  const [vapidSubject, setVapidSubject] = useState('');
  const [isUpdatingSubject, setIsUpdatingSubject] = useState(false);
  const [testStatus, setTestStatus] = useState<StatusFeedback | null>(null);
  const [debugInfo, setDebugInfo] = useState<StatusFeedback | null>(null);

  // Notification preferences
  const [channels, setChannels] = useState<Channel[]>([]);
  // Starts from the app's one definition of the built-in defaults, the same
  // one the server answers with for a source that has no saved settings.
  const [preferences, setPreferences] = useState<NotificationPreferences>(() => defaultNotificationPreferences());
  // Nothing is saved for this source yet: the values shown are the built-in
  // defaults, not another source's settings. The first save creates the row.
  const [usingDefaults, setUsingDefaults] = useState(false);
  // This source has its own settings, overriding the mesh-wide default (#5729).
  const [isOverride, setIsOverride] = useState(false);
  // A region feed lists only channels it has seen, so a saved id can be missing
  // from the list. Show it too, so the user can untick it and a save never drops
  // it unseen (#6307).
  const pickerChannels: Channel[] =
    caps.unsupportedHint === 'ingest'
      ? [
          ...channels,
          ...preferences.enabledChannels
            .filter(id => !channels.some(c => c.id === id))
            .map(id => ({ id, name: '', uplinkEnabled: false, downlinkEnabled: false }) as Channel),
        ].sort((a, b) => a.id - b.id)
      : channels;
  const [whitelistText, setWhitelistText] = useState('');
  const [blacklistText, setBlacklistText] = useState('');
  const [isSavingPreferences, setIsSavingPreferences] = useState(false);
  const numberScope = useNumberInputScope();
  
  // Inactive node monitoring
  const [selectedMonitoredNodes, setSelectedMonitoredNodes] = useState<string[]>([]);
  const [availableNodes, setAvailableNodes] = useState<any[]>([]);
  const [nodeSearchTerm, setNodeSearchTerm] = useState('');

  // Apprise configuration
  const [appriseUrls, setAppriseUrls] = useState('');
  const [isSavingApprise, setIsSavingApprise] = useState(false);
  const [appriseTestStatus, setAppriseTestStatus] = useState<StatusFeedback | null>(null);

  // Track timeouts for cleanup on unmount
  const timeoutsRef = useRef<ReturnType<typeof setTimeout>[]>([]);

  // Cleanup timeouts on unmount to prevent memory leaks
  useEffect(() => {
    return () => {
      timeoutsRef.current.forEach(timeout => clearTimeout(timeout));
      timeoutsRef.current = [];
    };
  }, []);

  // Check notification permission and subscription status
  useEffect(() => {
    void loadVapidStatus();
  }, []);

  // Reload source-scoped data whenever the active source changes. Preferences
  // are loaded *after* channels resolve (even when a source has zero channels,
  // e.g. MeshCore) so the saved enabledChannels overrides the "all channels"
  // default applied by loadChannels. Gating preference loading on
  // channels.length > 0 previously meant MeshCore sources — which return no
  // Meshtastic channels — never loaded their saved preferences.
  useEffect(() => {
    void loadChannels().finally(() => loadPreferences());
    if (caps.nodeMonitoring) void loadNodes();
    // Subscription state is per source too (#5493).
    void checkNotificationStatus();
  }, [currentSourceId]);

  // Fetch available nodes
  const loadNodes = async () => {
    try {
      // includeAllMeshcore=true so MeshCore nodes without a GPS fix are still
      // selectable as monitored nodes (needed for voltage-based battery alerts).
      const nodesQs = currentSourceId
        ? `?sourceId=${encodeURIComponent(currentSourceId)}&includeAllMeshcore=true`
        : '?includeAllMeshcore=true';
      const response = await api.get(`/api/nodes${nodesQs}`);
      const nodeList = Array.isArray(response) ? response : [];
      setAvailableNodes(nodeList);
    } catch (error) {
      logger.error('Failed to fetch nodes:', error);
    }
  };

  // Filter nodes based on search term
  const filteredNodes = useMemo(() => {
    if (!nodeSearchTerm.trim()) {
      return availableNodes;
    }
    const lowerSearch = nodeSearchTerm.toLowerCase().trim();
    return availableNodes.filter(node => {
      const longName = (node.user?.longName || node.longName || '').toLowerCase();
      const shortName = (node.user?.shortName || node.shortName || '').toLowerCase();
      const nodeId = (node.user?.id || node.nodeId || '').toLowerCase();
      return longName.includes(lowerSearch) ||
             shortName.includes(lowerSearch) ||
             nodeId.includes(lowerSearch);
    });
  }, [availableNodes, nodeSearchTerm]);

  // The set of node IDs actually present under the active source (already
  // source- and permission-scoped by /api/nodes).
  const availableNodeIds = useMemo(
    () => new Set(
      availableNodes
        .map(n => n.user?.id || n.nodeId)
        .filter((id): id is string => Boolean(id)),
    ),
    [availableNodes],
  );

  // Reconcile the loaded per-source selection against the nodes that actually
  // resolve under the active source: drop stale IDs (saved under another source
  // or for nodes that no longer exist), which the visible-only "Deselect all"
  // could never clear (issue #3486). Guard on a populated list so a failed or
  // not-yet-returned fetch can't wipe a valid selection. Runs on either
  // ordering of the nodes/prefs loads; the length guard prevents a re-render
  // loop and is a no-op once reconciled.
  useEffect(() => {
    if (availableNodeIds.size === 0) return;
    const pruned = reconcileMonitoredNodes(selectedMonitoredNodes, availableNodeIds);
    if (pruned.length !== selectedMonitoredNodes.length) {
      setSelectedMonitoredNodes(pruned);
    }
  }, [availableNodeIds, selectedMonitoredNodes]);

  const checkNotificationStatus = async () => {
    if (!('Notification' in window) || !('serviceWorker' in navigator) || !('PushManager' in window)) {
      logger.warn('Push notifications not fully supported');
      return;
    }

    setNotificationPermission(Notification.permission);

    const sourceId = currentSourceId;
    const isStale = () => currentSourceIdRef.current !== sourceId;

    try {
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.getSubscription();
      if (isStale()) return;
      setHasBrowserSubscription(!!subscription);

      if (!subscription) {
        setIsSubscribed(false);
        setOtherSourcesCount(0);
        return;
      }

      // Legacy/unified view with no source: the browser check is all we have.
      if (!sourceId) {
        setIsSubscribed(true);
        setOtherSourcesCount(0);
        return;
      }

      // The browser endpoint is shared by every source, so ask the server
      // whether THIS source holds a row for it (#5493).
      try {
        const status = await api.post<{ subscribed?: boolean; otherSources?: number }>(
          '/api/push/subscription-status',
          { endpoint: subscription.endpoint, sourceId },
        );
        if (isStale()) return;
        setIsSubscribed(!!status.subscribed);
        setOtherSourcesCount(Number(status.otherSources) || 0);
      } catch (error) {
        logger.warn('Failed to check per-source subscription status, using browser state:', error);
        if (isStale()) return;
        setIsSubscribed(true);
        setOtherSourcesCount(0);
      }
    } catch (error) {
      logger.error('Failed to check subscription status:', error);
    }
  };

  const loadVapidStatus = async () => {
    try {
      const response = await api.get<VapidStatus>('/api/push/status');
      setVapidStatus(response);
      if (response.subject) {
        setVapidSubject(response.subject);
      }
    } catch (error) {
      logger.error('Failed to load VAPID status:', error);
    }
  };

  const loadChannels = async () => {
    try {
      const channelList = await loadNotificationChannels(currentSourceId, sourceType);
      setChannels(channelList);

      // A region feed (MeshCore MQTT) can be very busy: never pre-tick its channels.
      if (preferences.enabledChannels.length === 0 && channelList.length > 0 && caps.unsupportedHint !== 'ingest') {
        setPreferences(prev => ({
          ...prev,
          enabledChannels: channelList.map(c => c.id)
        }));
      }
    } catch (error) {
      logger.error('Failed to load channels:', error);
    }
  };

  const loadPreferences = async () => {
    try {
      const qs = currentSourceId ? `?sourceId=${encodeURIComponent(currentSourceId)}` : '';
      const { usingDefaults: responseUsingDefaults, isOverride: responseIsOverride, usingMeshDefault: _usingMesh, ...response } =
        await api.get<NotificationPreferences & { usingDefaults?: boolean; isOverride?: boolean; usingMeshDefault?: boolean }>(`/api/push/preferences${qs}`);

      setUsingDefaults(responseUsingDefaults === true);
      setIsOverride(responseIsOverride === true);
      setPreferences(prev => ({ ...prev, ...response }));
      setWhitelistText(response.whitelist.join('\n'));
      setBlacklistText(response.blacklist.join('\n'));
      setSelectedMonitoredNodes(response.monitoredNodes || []);
      // Set Apprise URLs from preferences (now per-user)
      setAppriseUrls((response.appriseUrls || []).join('\n'));
    } catch (_error) {
      logger.debug('No saved preferences, using defaults');
    }
  };

  const sanitizeKeyword = (keyword: string): string => {
    const htmlEntities: Record<string, string> = {
      '<': '&lt;',
      '>': '&gt;',
      '&': '&amp;',
      '"': '&quot;',
      "'": '&#39;'
    };

    return keyword
      .trim()
      .slice(0, 100)
      .replace(/[<>&"']/g, char => htmlEntities[char]);
  };

  const savePreferences = async () => {
    // #5649: a blank or out-of-range number field is never saved.
    if (numberScope.invalid) return;
    setIsSavingPreferences(true);
    try {
      const whitelist = whitelistText
        .split('\n')
        .map(w => sanitizeKeyword(w))
        .filter(w => w.length > 0)
        .slice(0, 100);

      const blacklist = blacklistText
        .split('\n')
        .map(w => sanitizeKeyword(w))
        .filter(w => w.length > 0)
        .slice(0, 100);

      // Parse appriseUrls from textarea
      const parsedAppriseUrls = appriseUrls
        .split('\n')
        .map(url => url.trim())
        .filter(url => url.length > 0);

      const prefs: NotificationPreferences = {
        ...preferences,
        notifyOnInactiveNode: preferences.notifyOnInactiveNode,
        monitoredNodes: selectedMonitoredNodes,
        whitelist,
        blacklist,
        appriseUrls: parsedAppriseUrls
      };

      await api.post('/api/push/preferences', {
        ...editedPreferenceFields(prefs),
        sourceId: currentSourceId ?? undefined,
      });
      setPreferences(prefs);
      setUsingDefaults(false);
      // A save on a source creates (or updates) its override (#5729).
      if (currentSourceId) setIsOverride(true);
      logger.info('Notification preferences saved');
      showToast(t('notifications.preferences_saved'), 'success');
    } catch (error) {
      logger.error('Failed to save preferences:', error);
      // A rejected message template (#5593) carries a message worth showing.
      const code = (error as { code?: unknown } | null)?.code;
      const templateProblem = error instanceof Error && typeof code === 'string' && code.startsWith('TEMPLATE_');
      showToast(templateProblem ? error.message : t('notifications.alert_save_failed'), 'error');
    } finally {
      setIsSavingPreferences(false);
    }
  };

  const requestNotificationPermission = async () => {
    if (!('Notification' in window)) {
      alert(t('notifications.alert_not_supported'));
      return;
    }

    try {
      const permission = await Notification.requestPermission();
      setNotificationPermission(permission);

      if (permission !== 'granted') {
        logger.warn('Notification permission not granted:', permission);
      }
    } catch (error) {
      logger.error('Failed to request notification permission:', error);
      alert(t('notifications.alert_permission_failed'));
    }
  };

  const subscribeToNotifications = async () => {
    if (notificationPermission !== 'granted') {
      alert(t('notifications.alert_grant_permission'));
      return;
    }

    setIsSubscribing(true);
    setDebugInfo({ message: 'Starting subscription...', tone: 'info' });

    try {
      setDebugInfo({ message: 'Fetching VAPID public key...', tone: 'info' });
      logger.info('Fetching VAPID public key...');

      const response = await api.get<{ publicKey: string }>('/api/push/vapid-key');
      logger.info('VAPID key response:', response);
      setDebugInfo({ message: `Got VAPID key: ${response.publicKey ? 'Yes' : 'No'}`, tone: 'info' });

      const publicKey = response.publicKey;

      if (!publicKey) {
        throw new Error('VAPID public key not available');
      }

      setDebugInfo({ message: 'Creating push subscription...', tone: 'info' });
      logger.info('Subscribing to push notifications...');
      logger.info('VAPID public key (first 20 chars):', publicKey.substring(0, 20));
      logger.info('Converted key length:', urlBase64ToUint8Array(publicKey).length);

      const registration = await navigator.serviceWorker.ready;
      logger.info('Service worker ready, attempting subscription...');

      // One endpoint per browser, shared by every source: if this browser is
      // already subscribed on another source, subscribe() hands back that same
      // subscription, and we only add a row for this source (#5493). Never
      // unsubscribe and re-create here; that would kill the other sources.
      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey)
      });

      logger.info('Push subscription created:', subscription);
      setDebugInfo({ message: 'Saving subscription to server...', tone: 'info' });

      const subscriptionData = {
        subscription: {
          endpoint: subscription.endpoint,
          keys: {
            p256dh: arrayBufferToBase64(subscription.getKey('p256dh')!),
            auth: arrayBufferToBase64(subscription.getKey('auth')!)
          }
        },
        sourceId: currentSourceId ?? undefined
      };

      await api.post('/api/push/subscribe', subscriptionData);

      setIsSubscribed(true);
      setHasBrowserSubscription(true);
      setDebugInfo({ message: 'Successfully subscribed!', tone: 'success' });
      logger.info('Successfully subscribed to push notifications');

      const timeout = setTimeout(() => setDebugInfo(null), 5000);
      timeoutsRef.current.push(timeout);
    } catch (error: any) {
      logger.error('Failed to subscribe to push notifications:', error);
      setDebugInfo({ message: `Error: ${error.message}`, tone: 'error' });
      alert(t('notifications.alert_subscribe_failed', { error: error.message }));
    } finally {
      setIsSubscribing(false);
    }
  };

  const unsubscribeFromNotifications = async () => {
    // With no source (legacy/unified view) there is no per-source row to
    // target, so this means "leave everywhere".
    if (!currentSourceId) {
      await unsubscribeFromAllSources({ skipConfirm: true });
      return;
    }

    setIsSubscribing(true);
    try {
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.getSubscription();

      if (subscription) {
        // Server first, for THIS source only (#5493). The browser endpoint is
        // shared by every source, so only drop it once no source still uses it.
        const result = await api.post<{ remainingSources?: number }>('/api/push/unsubscribe', {
          endpoint: subscription.endpoint,
          sourceId: currentSourceId,
        });
        const remaining = Number(result?.remainingSources) || 0;
        if (remaining === 0) {
          await subscription.unsubscribe();
          setHasBrowserSubscription(false);
        }
        setOtherSourcesCount(remaining);
      }

      setIsSubscribed(false);
      logger.info('Unsubscribed this source from push notifications');
    } catch (error) {
      logger.error('Failed to unsubscribe:', error);
      alert(t('notifications.alert_unsubscribe_failed'));
    } finally {
      setIsSubscribing(false);
    }
  };

  const unsubscribeFromAllSources = async (opts: { skipConfirm?: boolean } = {}) => {
    if (!opts.skipConfirm && !window.confirm(t('notifications.unsubscribe_all_confirm'))) {
      return;
    }

    setIsSubscribing(true);
    try {
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.getSubscription();

      if (subscription) {
        await api.post('/api/push/unsubscribe-all', { endpoint: subscription.endpoint });
        await subscription.unsubscribe();
      }

      setIsSubscribed(false);
      setHasBrowserSubscription(false);
      setOtherSourcesCount(0);
      logger.info('Unsubscribed from push notifications on all sources');
    } catch (error) {
      logger.error('Failed to unsubscribe from all sources:', error);
      alert(t('notifications.alert_unsubscribe_failed'));
    } finally {
      setIsSubscribing(false);
    }
  };

  const updateVapidSubject = async () => {
    setIsUpdatingSubject(true);
    try {
      await api.put('/api/push/vapid-subject', { subject: vapidSubject });
      logger.info('VAPID subject updated');
      await loadVapidStatus();
    } catch (error) {
      logger.error('Failed to update VAPID subject:', error);
      alert(t('notifications.alert_update_email_failed'));
    } finally {
      setIsUpdatingSubject(false);
    }
  };

  const sendTestNotification = async () => {
    setTestStatus({ message: 'Sending...', tone: 'info' });

    try {
      const response = await api.post<{ sent: number; failed: number }>('/api/push/test', {});
      setTestStatus({ message: `Sent: ${response.sent}, Failed: ${response.failed}`, tone: 'success' });
      const timeout = setTimeout(() => setTestStatus(null), 5000);
      timeoutsRef.current.push(timeout);
    } catch (error) {
      logger.error('Failed to send test notification:', error);
      setTestStatus({ message: 'Failed to send test notification', tone: 'error' });
      const timeout = setTimeout(() => setTestStatus(null), 5000);
      timeoutsRef.current.push(timeout);
    }
  };

  const saveAppriseUrls = async () => {
    setIsSavingApprise(true);
    try {
      const urls = appriseUrls
        .split('\n')
        .map(url => url.trim())
        .filter(url => url.length > 0);

      // Save only the URL list (per-user Apprise URLs); the server merges it
      // onto the stored row.
      await api.post('/api/push/preferences', { appriseUrls: urls, sourceId: currentSourceId ?? undefined });
      setPreferences(prev => ({ ...prev, appriseUrls: urls }));
      logger.info('Apprise URLs configured successfully');
      setAppriseTestStatus({ message: 'Configuration saved', tone: 'success' });
      const timeout = setTimeout(() => setAppriseTestStatus(null), 3000);
      timeoutsRef.current.push(timeout);
    } catch (error) {
      logger.error('Failed to configure Apprise URLs:', error);
      setAppriseTestStatus({ message: 'Failed to save configuration', tone: 'error' });
      const timeout = setTimeout(() => setAppriseTestStatus(null), 5000);
      timeoutsRef.current.push(timeout);
    } finally {
      setIsSavingApprise(false);
    }
  };

  const testAppriseConnection = async () => {
    setAppriseTestStatus({ message: 'Sending test notification...', tone: 'info' });
    try {
      const response = await api.post<{ success: boolean; message: string }>('/api/apprise/test', { sourceId: currentSourceId ?? undefined });
      if (response.success) {
        setAppriseTestStatus({ message: response.message, tone: 'success' });
      } else {
        setAppriseTestStatus({ message: response.message, tone: 'warning' });
      }
      const timeout = setTimeout(() => setAppriseTestStatus(null), 5000);
      timeoutsRef.current.push(timeout);
    } catch (error) {
      logger.error('Failed to test Apprise connection:', error);
      setAppriseTestStatus({ message: 'Connection test failed', tone: 'error' });
      const timeout = setTimeout(() => setAppriseTestStatus(null), 5000);
      timeoutsRef.current.push(timeout);
    }
  };

  function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
    const padding = '='.repeat((4 - base64String.length % 4) % 4);
    const base64 = (base64String + padding)
      .replace(/\-/g, '+')
      .replace(/_/g, '/');

    const rawData = window.atob(base64);
    const outputArray = new Uint8Array(rawData.length);

    for (let i = 0; i < rawData.length; ++i) {
      outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray as Uint8Array<ArrayBuffer>;
  }

  function arrayBufferToBase64(buffer: ArrayBuffer): string {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let i = 0; i < bytes.byteLength; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return window.btoa(binary);
  }

  const isSupported = 'Notification' in window && 'serviceWorker' in navigator && 'PushManager' in window;
  const isPWAInstalled = window.matchMedia('(display-mode: standalone)').matches;
  const isSecureContext = window.isSecureContext;
  const isLocalhost = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';

  return (
    <NumberInputScope scope={numberScope}>
    <div className={`tab-content ${styles.root}`}>
      <h2>{t('notifications.title')}</h2>

      {/* Picker + settings share one flex row on a landscape phone (#6211): the
          picker becomes a left rail so the form keeps the full usable height. */}
      <div className={sectionNavLayout.shell}>
      <SectionNav
        searchable
        searchPlaceholder={t('config_search.filter_notifications', 'Search notification settings...')}
        searchLabel={t('config_search.filter_notifications', 'Search notification settings...')}
        noMatchesLabel={t('config_search.no_sections', 'No matching sections')}
        items={notificationsNavItems(t)}
      />
      <div className={sectionNavLayout.body}>

      {/* Mesh-wide default + this source's override state (#5729). */}
      <NotificationScopePanel
        sourceId={currentSourceId ?? null}
        isOverride={isOverride}
        onChanged={() => { void loadPreferences(); }}
      />

      {usingDefaults && currentSourceId && (
        <p
          className={styles.defaultsNotice}
          role="status"
          style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', margin: '0 0 16px', padding: '10px 12px', borderRadius: '6px', fontSize: '14px' }}
        >
          <UiIcon name="info" size={16} />
          <span>{t(!caps.dm ? 'notifications.using_defaults_notice_no_dm' : caps.dm && !caps.channels ? 'notifications.using_defaults_notice_dm_only' : isMeshCore ? 'notifications.using_defaults_notice_meshcore' : 'notifications.using_defaults_notice')}</span>
        </p>
      )}

      {/* ========================================
          SECTION 1: Notification Services & Filtering (Top)
          ======================================== */}
      <div id="notif-services" className="settings-section">
        <h3><UiIcon name="notifications" /> {t('notifications.services_title')}</h3>
        <p className={styles.muted} style={{ marginBottom: '24px' }}>
          {t('notifications.services_description')}
        </p>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))', gap: '16px', marginBottom: '32px' }}>
          {/* Web Push / System Notifications Toggle */}
          <div
            className={`${styles.serviceCard} ${preferences.enableWebPush ? styles.serviceCardEnabled : ''}`}
            style={{ padding: '16px', borderRadius: '6px' }}
          >
            <label style={{ display: 'flex', alignItems: 'center', gap: '12px', cursor: 'pointer', margin: 0 }}>
              <input
                type="checkbox"
                checked={preferences.enableWebPush}
                onChange={(e) => {
                  setPreferences(prev => ({
                    ...prev,
                    enableWebPush: e.target.checked
                  }));
                }}
                style={{ width: '20px', height: '20px' }}
              />
              <div>
                <div style={{ fontWeight: '600', fontSize: '15px' }}>
                  <UiIcon name={'__TAURI__' in window ? 'monitor' : 'companion'} /> {'__TAURI__' in window ? t('notifications.system_notifications_title', 'System Notifications') : t('notifications.webpush_title')}
                </div>
                <div className={styles.muted} style={{ fontSize: '12px', marginTop: '4px' }}>
                  {'__TAURI__' in window ? t('notifications.system_notifications_description', 'Native desktop notifications for mesh activity') : t('notifications.webpush_description')}
                </div>
              </div>
            </label>
          </div>

          {/* Apprise Toggle */}
          <div
            className={`${styles.serviceCard} ${preferences.enableApprise ? styles.serviceCardEnabled : ''}`}
            style={{ padding: '16px', borderRadius: '6px' }}
          >
            <label style={{ display: 'flex', alignItems: 'center', gap: '12px', cursor: 'pointer', margin: 0 }}>
              <input
                type="checkbox"
                checked={preferences.enableApprise}
                onChange={(e) => {
                  setPreferences(prev => ({
                    ...prev,
                    enableApprise: e.target.checked
                  }));
                }}
                style={{ width: '20px', height: '20px' }}
              />
              <div>
                <div style={{ fontWeight: '600', fontSize: '15px' }}>
                  <UiIcon name="notifications" /> {t('notifications.apprise_title')}
                </div>
                <div className={styles.muted} style={{ fontSize: '12px', marginTop: '4px' }}>
                  {t('notifications.apprise_description')}
                </div>
              </div>
            </label>
          </div>
        </div>

        {/* Filtering Section */}
        <h4 style={{ marginTop: '32px', marginBottom: '16px' }}><UiIcon name="settings" /> {t('notifications.filtering_title')}</h4>
        <p className={styles.muted} style={{ marginBottom: '24px', fontSize: '14px' }}><Trans i18nKey="notifications.filtering_description" components={{ strong: <strong /> }} /></p>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '24px', marginBottom: '24px' }}>
          {/* Channel/DM Selection */}
          <div>
            <div className={styles.panel} style={{
              padding: '20px',
              borderRadius: '8px'
            }}>
              <h4 style={{ marginTop: '0', marginBottom: '16px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <UiIcon name="announcement" /> {t('notifications.sources_title')}
              </h4>

              {/* Direct Messages Toggle — Meshtastic only (MeshCore message
                  events don't reach the notification service) */}
              {caps.dm && (
              <div className={styles.row} style={{
                padding: '12px',
                borderRadius: '6px',
                marginBottom: '16px'
              }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', margin: 0 }}>
                  <input
                    type="checkbox"
                    checked={preferences.enableDirectMessages}
                    onChange={(e) => {
                      setPreferences(prev => ({
                        ...prev,
                        enableDirectMessages: e.target.checked
                      }));
                    }}
                    style={{ width: '18px', height: '18px' }}
                  />
                  <span style={{ fontWeight: '500' }}><UiIcon name="messages" /> {t(isMeshCore ? 'notifications.direct_messages_meshcore' : 'notifications.direct_messages')}</span>
                </label>
              </div>
              )}

              {/* Emoji Reactions Toggle — Meshtastic only */}
              {caps.emoji && (
              <div className={styles.row} style={{
                padding: '12px',
                borderRadius: '6px',
                marginBottom: '16px'
              }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', margin: 0 }}>
                  <input
                    type="checkbox"
                    checked={preferences.notifyOnEmoji}
                    onChange={(e) => {
                      setPreferences(prev => ({
                        ...prev,
                        notifyOnEmoji: e.target.checked
                      }));
                    }}
                    style={{ width: '18px', height: '18px' }}
                  />
                  <span style={{ fontWeight: '500' }}><UiIcon name="reaction" /> {t('notifications.emoji_reactions')}</span>
                </label>
              </div>
              )}

              {/* MQTT Messages Toggle — Meshtastic only */}
              {caps.mqtt && (
              <div className={styles.row} style={{
                padding: '12px',
                borderRadius: '6px',
                marginBottom: '16px'
              }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', margin: 0 }}>
                  <input
                    type="checkbox"
                    checked={preferences.notifyOnMqtt}
                    onChange={(e) => {
                      setPreferences(prev => ({
                        ...prev,
                        notifyOnMqtt: e.target.checked
                      }));
                    }}
                    style={{ width: '18px', height: '18px' }}
                  />
                  <span style={{ fontWeight: '500' }}><UiIcon name="radioSignal" /> {t('notifications.mqtt_messages')}</span>
                </label>
              </div>
              )}

              {/* New Node Toggle — supported on both Meshtastic (node DB) and
                  MeshCore (contact-advert discovery). */}
              {caps.newNode === 'on' ? (
              <div className={styles.row} style={{
                padding: '12px',
                borderRadius: '6px',
                marginBottom: '16px'
              }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', margin: 0 }}>
                  <input
                    type="checkbox"
                    checked={preferences.notifyOnNewNode}
                    onChange={(e) => {
                      setPreferences(prev => ({
                        ...prev,
                        notifyOnNewNode: e.target.checked
                      }));
                    }}
                    style={{ width: '18px', height: '18px' }}
                  />
                  <span style={{ fontWeight: '500' }}><UiIcon name="sparkles" /> {t('notifications.new_nodes')}</span>
                </label>
                {caps.newNodeNote && (
                  <div className={styles.muted} style={{ fontSize: '12px', marginTop: '6px' }}>
                    {t(caps.newNodeNote === 'feed_learning' ? 'notifications.new_nodes_feed_note' : caps.newNodeNote === 'reticulum_learning' ? 'notifications.new_nodes_reticulum_note' : 'notifications.new_nodes_repeater_note', {
                      hours: NEW_NODE_LEARN_HOURS,
                      cap: NEW_NODE_CAP_PER_HOUR,
                    })}
                  </div>
                )}
              </div>
              ) : null}
              {caps.unsupportedHint && (
              <div className={styles.muted} style={{ fontSize: '12px', marginBottom: '16px' }}>
                {t(caps.unsupportedHint === 'ingest' ? 'notifications.ingest_unsupported_hint_feed' : caps.unsupportedHint === 'reticulum' ? 'notifications.reticulum_unsupported_hint' : 'notifications.repeater_unsupported_hint')}
              </div>
              )}

              {/* Traceroute Success Toggle — Meshtastic only (no MeshCore equivalent) */}
              {caps.traceroute && (
              <div className={styles.row} style={{
                padding: '12px',
                borderRadius: '6px',
                marginBottom: '16px'
              }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', margin: 0 }}>
                  <input
                    type="checkbox"
                    checked={preferences.notifyOnTraceroute}
                    onChange={(e) => {
                      setPreferences(prev => ({
                        ...prev,
                        notifyOnTraceroute: e.target.checked
                      }));
                    }}
                    style={{ width: '18px', height: '18px' }}
                  />
                  <span style={{ fontWeight: '500' }}><UiIcon name="route" /> {t(isMeshCore ? 'notifications.traceroutes_meshcore' : 'notifications.traceroutes')}</span>
                </label>
              </div>
              )}

              {/* Automatic traces (M3): MeshCore Companion only. Scheduled and
                  Automation Engine traces alert only when this is on (default off). */}
              {caps.autoTrace && (
              <div className={styles.row} style={{
                padding: '12px',
                borderRadius: '6px',
                marginBottom: '16px'
              }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', margin: 0 }}>
                  <input
                    type="checkbox"
                    data-testid="notify-on-auto-trace"
                    checked={preferences.notifyOnAutoTrace}
                    onChange={(e) => {
                      setPreferences(prev => ({
                        ...prev,
                        notifyOnAutoTrace: e.target.checked
                      }));
                    }}
                    style={{ width: '18px', height: '18px' }}
                  />
                  <span style={{ fontWeight: '500' }}><UiIcon name="route" /> {t('notifications.notify_on_auto_trace')}</span>
                </label>
                <div className={styles.muted} style={{ fontSize: '12px', marginTop: '4px' }}>
                  {t('notifications.notify_on_auto_trace_help_v2')}
                </div>
              </div>
              )}

              {/* Mentions Toggle: MeshCore only. Fires when a channel message
                  or room post names this source's own node as @[Name]. */}
              {caps.mention && (
              <div className={styles.row} style={{
                padding: '12px',
                borderRadius: '6px',
                marginBottom: '16px'
              }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', margin: 0 }}>
                  <input
                    type="checkbox"
                    checked={preferences.notifyOnMention}
                    onChange={(e) => {
                      setPreferences(prev => ({
                        ...prev,
                        notifyOnMention: e.target.checked
                      }));
                    }}
                    style={{ width: '18px', height: '18px' }}
                  />
                  <span style={{ fontWeight: '500' }}><UiIcon name="messages" /> {t('notifications.notify_on_mention')}</span>
                </label>
                <div className={styles.muted} style={{ fontSize: '12px', marginTop: '4px' }}>
                  {t('notifications.notify_on_mention_help')}
                </div>
              </div>
              )}

              {/* Waypoint Arrival Toggle — Meshtastic only (#4750). MeshCore has
                  no waypoint concept, so the whole block is gated like
                  traceroutes above. */}
              {caps.waypoint && (
              <div className={styles.row} style={{
                padding: '12px',
                borderRadius: '6px',
                marginBottom: '16px'
              }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', margin: 0 }}>
                  <input
                    type="checkbox"
                    checked={preferences.notifyOnWaypoint}
                    onChange={(e) => {
                      setPreferences(prev => ({
                        ...prev,
                        notifyOnWaypoint: e.target.checked
                      }));
                    }}
                    style={{ width: '18px', height: '18px' }}
                  />
                  <span style={{ fontWeight: '500' }}><UiIcon name="location" /> {t('notifications.notify_on_waypoint', 'Waypoint arrivals')}</span>
                </label>

                {preferences.notifyOnWaypoint && (
                  <>
                    <div style={{ marginLeft: '28px', marginTop: '8px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <label htmlFor="waypointRadiusKm" style={{ margin: 0, fontSize: '0.9em', color: 'var(--color-text-subtle)' }}>
                        {t('notifications.waypoint_radius_label', 'Alert within')}
                      </label>
                      <NumberInput
                        id="waypointRadiusKm"
                        // A zero radius would read as "on" while silently
                        // matching nothing, so the floor is 1 km.
                        min={1}
                        max={20037}
                        step="any"
                        value={preferences.waypointRadiusKm}
                        onChange={(waypointRadiusKm) => setPreferences(prev => ({ ...prev, waypointRadiusKm }))}
                        style={{
                          width: '80px',
                          padding: '0.35rem 0.5rem',
                          background: 'var(--color-bg)',
                          border: '1px solid var(--color-surface-active)',
                          borderRadius: '4px',
                          color: 'var(--color-text)'
                        }}
                      />
                      <span style={{ fontSize: '0.9em', color: 'var(--color-text-subtle)' }}>km</span>
                    </div>

                    <div style={{ marginLeft: '28px', marginTop: '8px', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                      <label htmlFor="waypointCenterLat" style={{ margin: 0, fontSize: '0.9em', color: 'var(--color-text-subtle)' }}>
                        {t('notifications.waypoint_center_label', 'Measured from')}
                      </label>
                      <NumberInput
                        id="waypointCenterLat"
                        step="any"
                        allowEmpty
                        placeholder={t('notifications.waypoint_center_lat_placeholder', 'latitude')}
                        value={preferences.waypointCenterLat}
                        onChange={(waypointCenterLat) => setPreferences(prev => ({ ...prev, waypointCenterLat }))}
                        style={{
                          width: '120px',
                          padding: '0.35rem 0.5rem',
                          background: 'var(--color-bg)',
                          border: '1px solid var(--color-surface-active)',
                          borderRadius: '4px',
                          color: 'var(--color-text)'
                        }}
                      />
                      <NumberInput
                        id="waypointCenterLon"
                        step="any"
                        allowEmpty
                        aria-label={t('notifications.waypoint_center_lon_placeholder', 'longitude')}
                        placeholder={t('notifications.waypoint_center_lon_placeholder', 'longitude')}
                        value={preferences.waypointCenterLon}
                        onChange={(waypointCenterLon) => setPreferences(prev => ({ ...prev, waypointCenterLon }))}
                        style={{
                          width: '120px',
                          padding: '0.35rem 0.5rem',
                          background: 'var(--color-bg)',
                          border: '1px solid var(--color-surface-active)',
                          borderRadius: '4px',
                          color: 'var(--color-text)'
                        }}
                      />
                    </div>

                    <p style={{ marginLeft: '28px', marginTop: '6px', marginBottom: 0, fontSize: '0.8em', color: 'var(--color-text-subtle)', fontStyle: 'italic' }}>
                      {t(
                        'notifications.waypoint_hint',
                        'Leave the coordinates empty to measure from this source\'s own node, which follows it when mobile. You are alerted once per waypoint; rebroadcasts of one you have already seen stay silent.'
                      )}
                    </p>
                  </>
                )}
              </div>
              )}

              {/* Inactive-node, low-battery and monitored-node picker: sources with
                  node health only (Reticulum has none). */}
              {caps.nodeMonitoring && (
              <>
              {/* Inactive Node Notifications */}
              <div className={styles.row} style={{
                padding: '12px',
                borderRadius: '6px',
                marginBottom: '16px'
              }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', margin: 0 }}>
                  <input
                    type="checkbox"
                    checked={preferences.notifyOnInactiveNode}
                    onChange={(e) => {
                      setPreferences(prev => ({
                        ...prev,
                        notifyOnInactiveNode: e.target.checked
                      }));
                    }}
                    style={{ width: '18px', height: '18px' }}
                  />
                  <span style={{ fontWeight: '500' }}><UiIcon name="alert" /> {t('notifications.notify_on_inactive_node')}</span>
                </label>

                <label style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', margin: '12px 0 0 0' }}>
                  <input
                    type="checkbox"
                    checked={preferences.notifyOnLowBattery}
                    onChange={(e) => {
                      setPreferences(prev => ({
                        ...prev,
                        notifyOnLowBattery: e.target.checked
                      }));
                    }}
                    style={{ width: '18px', height: '18px' }}
                  />
                  <span style={{ fontWeight: '500' }}><UiIcon name="battery" /> {t('notifications.notify_on_low_battery')}</span>
                </label>

                {preferences.notifyOnLowBattery && caps.batteryUnit === 'percent' && (
                  <div style={{ marginLeft: '28px', marginTop: '8px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <label htmlFor="lowBatteryThreshold" style={{ margin: 0, fontSize: '0.9em', color: 'var(--color-text-subtle)' }}>
                      {t('notifications.low_battery_threshold_label')}
                    </label>
                    <NumberInput
                      id="lowBatteryThreshold"
                      min={0}
                      max={100}
                      integer
                      value={preferences.lowBatteryThreshold}
                      onChange={(lowBatteryThreshold) => setPreferences(prev => ({ ...prev, lowBatteryThreshold }))}
                      style={{
                        width: '70px',
                        padding: '0.35rem 0.5rem',
                        background: 'var(--color-bg)',
                        border: '1px solid var(--color-surface-active)',
                        borderRadius: '4px',
                        color: 'var(--color-text)'
                      }}
                    />
                    <span style={{ fontSize: '0.9em', color: 'var(--color-text-subtle)' }}>%</span>
                  </div>
                )}

                {preferences.notifyOnLowBattery && caps.batteryUnit === 'voltage' && (
                  <div style={{ marginLeft: '28px', marginTop: '8px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <label htmlFor="lowBatteryVoltageThreshold" style={{ margin: 0, fontSize: '0.9em', color: 'var(--color-text-subtle)' }}>
                      {t('notifications.low_battery_voltage_threshold_label')}
                    </label>
                    <NumberInput
                      id="lowBatteryVoltageThreshold"
                      min={0}
                      max={20000}
                      step={50}
                      integer
                      value={preferences.lowBatteryVoltageThreshold}
                      onChange={(lowBatteryVoltageThreshold) => setPreferences(prev => ({ ...prev, lowBatteryVoltageThreshold }))}
                      style={{
                        width: '90px',
                        padding: '0.35rem 0.5rem',
                        background: 'var(--color-bg)',
                        border: '1px solid var(--color-surface-active)',
                        borderRadius: '4px',
                        color: 'var(--color-text)'
                      }}
                    />
                    <span style={{ fontSize: '0.9em', color: 'var(--color-text-subtle)' }}>mV</span>
                  </div>
                )}

                {preferences.notifyOnLowBattery && (
                  <p style={{ marginLeft: '28px', marginTop: '6px', marginBottom: 0, fontSize: '0.8em', color: 'var(--color-text-subtle)', fontStyle: 'italic' }}>
                    {caps.batteryUnit === 'voltage'
                      ? t('notifications.low_battery_threshold_hint_voltage', 'MeshCore nodes report battery as a voltage (mV) rather than a percentage.')
                      : t('notifications.low_battery_threshold_hint_percent', 'Meshtastic nodes report battery as a percentage of full charge.')}
                  </p>
                )}

                {(preferences.notifyOnInactiveNode || preferences.notifyOnLowBattery) && (
                  <div style={{ 
                    marginLeft: '28px', 
                    marginTop: '12px',
                    padding: '12px',
                    background: 'var(--color-surface)',
                    border: '1px solid var(--color-surface-active)',
                    borderRadius: '6px'
                  }}>
                    <p style={{ marginBottom: '0.75rem', fontSize: '0.9em', color: 'var(--color-text-subtle)' }}>
                      {t('notifications.monitored_nodes_description')}
                    </p>
                    
                    {/* Search bar */}
                    <input
                      type="text"
                      placeholder={t('notifications.search_nodes')}
                      value={nodeSearchTerm}
                      onChange={(e) => setNodeSearchTerm(e.target.value)}
                      style={{
                        width: '100%',
                        padding: '0.5rem',
                        marginBottom: '0.75rem',
                        background: 'var(--color-bg)',
                        border: '1px solid var(--color-surface-active)',
                        borderRadius: '4px',
                        color: 'var(--color-text)'
                      }}
                    />
                    
                    {/* Select/Deselect buttons */}
                    <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.75rem' }}>
                      <button
                        onClick={() => {
                          const searchActive = nodeSearchTerm.trim().length > 0;
                          const availableIds = availableNodes
                            .map(n => n.user?.id || n.nodeId)
                            .filter((id): id is string => Boolean(id));
                          const filteredIds = filteredNodes
                            .map(n => n.user?.id || n.nodeId)
                            .filter((id): id is string => Boolean(id));
                          setSelectedMonitoredNodes(
                            selectAllMonitoredNodes(selectedMonitoredNodes, availableIds, filteredIds, searchActive),
                          );
                        }}
                        className="btn-secondary"
                        style={{ padding: '0.4rem 0.8rem', fontSize: '12px' }}
                      >
                        {t('common.select_all')}
                      </button>
                      <button
                        onClick={() => {
                          const searchActive = nodeSearchTerm.trim().length > 0;
                          const filteredIds = filteredNodes
                            .map(n => n.user?.id || n.nodeId)
                            .filter((id): id is string => Boolean(id));
                          setSelectedMonitoredNodes(
                            deselectAllMonitoredNodes(selectedMonitoredNodes, filteredIds, searchActive),
                          );
                        }}
                        className="btn-secondary"
                        style={{ padding: '0.4rem 0.8rem', fontSize: '12px' }}
                      >
                        {t('common.deselect_all')}
                      </button>
                    </div>
                    
                    {/* Node list */}
                    <div style={{
                      maxHeight: '300px',
                      overflowY: 'auto',
                      border: '1px solid var(--color-surface-active)',
                      borderRadius: '4px',
                      background: 'var(--color-bg)'
                    }}>
                      {filteredNodes.length === 0 ? (
                        <div style={{ padding: '1rem', textAlign: 'center', color: 'var(--color-text-subtle)' }}>
                          {nodeSearchTerm ? t('notifications.no_nodes_match') : t('notifications.no_nodes_available')}
                        </div>
                      ) : (
                        filteredNodes.map(node => {
                          const nodeId = node.user?.id || node.nodeId;
                          return (
                            <div
                              key={nodeId}
                              style={{
                                padding: '0.5rem 0.75rem',
                                borderBottom: '1px solid var(--color-surface-hover)',
                                display: 'flex',
                                alignItems: 'center',
                                cursor: 'pointer',
                                transition: 'background 0.1s'
                              }}
                              onMouseEnter={(e) => e.currentTarget.style.background = 'var(--color-surface)'}
                              onMouseLeave={(e) => e.currentTarget.style.background = 'transparent'}
                              onClick={() => {
                                setSelectedMonitoredNodes(prev =>
                                  prev.includes(nodeId)
                                    ? prev.filter(id => id !== nodeId)
                                    : [...prev, nodeId]
                                );
                              }}
                            >
                              <input
                                type="checkbox"
                                checked={selectedMonitoredNodes.includes(nodeId)}
                                onChange={() => {
                                  setSelectedMonitoredNodes(prev =>
                                    prev.includes(nodeId)
                                      ? prev.filter(id => id !== nodeId)
                                      : [...prev, nodeId]
                                  );
                                }}
                                onClick={(e) => e.stopPropagation()}
                                style={{ width: 'auto', margin: 0, marginRight: '0.75rem', cursor: 'pointer' }}
                              />
                              <div style={{ flex: 1 }}>
                                <div style={{ fontWeight: '500', color: 'var(--color-text)' }}>
                                  {node.user?.longName || node.longName || node.user?.shortName || node.shortName || nodeId || 'Unknown'}
                                </div>
                                {(node.user?.longName || node.longName || node.user?.shortName || node.shortName) && (
                                  <div style={{ fontSize: '12px', color: 'var(--color-text-subtle)' }}>
                                    {nodeId}
                                  </div>
                                )}
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                    
                    {/* Selection count */}
                    <div style={{ marginTop: '0.75rem', fontSize: '13px', color: 'var(--color-text-subtle)' }}>
                      {t('notifications.monitored_nodes_count', { count: selectedMonitoredNodes.length })}
                      {selectedMonitoredNodes.length === 0 && (
                        <span style={{ color: 'var(--color-warning)', marginLeft: '0.5rem' }}>
                          ({t('notifications.no_nodes_selected_warning')})
                        </span>
                      )}
                    </div>
                  </div>
                )}
              </div>
              </>
              )}

              {/* Server Events Notifications */}
              <div className={styles.row} style={{
                padding: '12px',
                borderRadius: '6px',
                marginBottom: '16px'
              }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', margin: 0 }}>
                  <input
                    type="checkbox"
                    checked={preferences.notifyOnServerEvents}
                    onChange={(e) => {
                      setPreferences(prev => ({
                        ...prev,
                        notifyOnServerEvents: e.target.checked
                      }));
                    }}
                    style={{ width: '18px', height: '18px' }}
                  />
                  <span style={{ fontWeight: '500' }}>{t('notifications.notify_on_server_events')}</span>
                </label>

                {preferences.notifyOnServerEvents && (
                  <div style={{
                    marginLeft: '28px',
                    marginTop: '12px',
                    padding: '12px',
                    background: 'var(--color-surface)',
                    border: '1px solid var(--color-surface-active)',
                    borderRadius: '6px'
                  }}>
                    <p style={{ marginBottom: '0.5rem', fontSize: '0.9em', color: 'var(--color-text-subtle)' }}>
                      {t('notifications.server_events_description')}
                    </p>
                    <ul style={{
                      margin: '0.5rem 0 0 1.5rem',
                      padding: 0,
                      fontSize: '0.85em',
                      color: 'var(--color-text-muted)',
                      listStyleType: 'disc'
                    }}>
                      <li>{t('notifications.server_events_startup')}</li>
                      {caps.connectionEvents === 'radio' && (
                        <>
                          <li>{t('notifications.server_events_disconnect')}</li>
                          <li>{t('notifications.server_events_reconnect')}</li>
                        </>
                      )}
                      {caps.connectionEvents === 'bridge' && (
                        <>
                          <li>{t('notifications.server_events_disconnect_bridge')}</li>
                          <li>{t('notifications.server_events_reconnect_bridge')}</li>
                        </>
                      )}
                      {caps.connectionEvents === 'broker' && (
                        <>
                          <li>{t('notifications.server_events_disconnect_broker')}</li>
                          <li>{t('notifications.server_events_reconnect_broker')}</li>
                        </>
                      )}
                    </ul>
                  </div>
                )}
              </div>

              {/* Prefix with Node Name */}
              <div className={styles.row} style={{
                padding: '12px',
                borderRadius: '6px',
                marginBottom: '16px'
              }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', margin: 0 }}>
                  <input
                    type="checkbox"
                    checked={preferences.prefixWithNodeName}
                    onChange={(e) => {
                      setPreferences(prev => ({
                        ...prev,
                        prefixWithNodeName: e.target.checked
                      }));
                    }}
                    style={{ width: '18px', height: '18px' }}
                  />
                  <span style={{ fontWeight: '500' }}>{t('notifications.prefix_with_node_name')}</span>
                </label>

                {preferences.prefixWithNodeName && (
                  <div style={{
                    marginLeft: '28px',
                    marginTop: '12px',
                    padding: '12px',
                    background: 'var(--color-surface)',
                    border: '1px solid var(--color-surface-active)',
                    borderRadius: '6px'
                  }}>
                    <p style={{ marginBottom: '0', fontSize: '0.9em', color: 'var(--color-text-subtle)' }}>
                      {t('notifications.prefix_with_node_name_description')}
                    </p>
                  </div>
                )}
              </div>

              {/* Message notification format (#5593, #6278) — shown for every
                  source type that sends message notifications (Meshtastic and
                  MeshCore share it); gated by caps.messageFilters. */}
              {caps.messageFilters && (
                <NotificationFormatSection
                  titleTemplate={preferences.messageTitleTemplate}
                  bodyTemplate={preferences.messageBodyTemplate}
                  sourceName={currentSourceName}
                  prefixWithNodeName={preferences.prefixWithNodeName}
                  textMaxPush={preferences.messageTextMaxPush}
                  textMaxApprise={preferences.messageTextMaxApprise}
                  showApprise={preferences.enableApprise}
                  onChange={(next) => setPreferences(prev => ({ ...prev, ...next }))}
                  onTextMaxChange={(next) => setPreferences(prev => ({ ...prev, ...next }))}
                />
              )}

              {/* Channel Selection — Meshtastic only (channel message
                  notifications don't fire for MeshCore) */}
              {caps.channels && (
              <div className={styles.channelBox} style={{
                borderRadius: '6px',
                padding: '12px'
              }}>
                <div style={{ fontWeight: '600', marginBottom: '8px' }}>{t('notifications.channels')}:</div>
                {caps.unsupportedHint === 'ingest' && (
                  <p className={styles.muted} style={{ fontSize: '12px', margin: '0 0 8px' }}>
                    {t('notifications.ingest_channels_warning')}
                  </p>
                )}
                {pickerChannels.length === 0 ? (
                  <p className={styles.muted} style={{ fontSize: '14px', margin: 0 }}>{t('notifications.no_channels')}</p>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    {pickerChannels.map(channel => (
                      <label
                        key={channel.id}
                        style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}
                      >
                        <input
                          type="checkbox"
                          checked={preferences.enabledChannels.includes(channel.id)}
                          onChange={(e) => {
                            setPreferences(prev => ({
                              ...prev,
                              enabledChannels: e.target.checked
                                ? [...prev.enabledChannels, channel.id]
                                : prev.enabledChannels.filter(id => id !== channel.id)
                            }));
                          }}
                          style={{ width: '16px', height: '16px' }}
                        />
                        <span style={{ fontSize: '14px' }}>
                          {(channel as { legacy?: boolean }).legacy
                            ? t('notifications.channel_legacy', { id: channel.id, defaultValue: 'Channel {{id}} (older messages)' })
                            : channel.name || t('notifications.channel_number', { id: channel.id })}
                        </span>
                      </label>
                    ))}
                  </div>
                )}
              </div>
              )}
            </div>
          </div>

          {/* Keyword Filtering — Meshtastic only (filters message notifications,
              which don't fire for MeshCore) */}
          {caps.messageFilters && (
          <div>
            <div className={styles.panel} style={{
              padding: '20px',
              borderRadius: '8px'
            }}>
              <h4 style={{ marginTop: '0', marginBottom: '16px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <UiIcon name="text" /> {t('notifications.keyword_filtering')}
              </h4>

              {/* Whitelist */}
              <div style={{ marginBottom: '16px' }}>
                <label className={styles.allowLabel} style={{
                  display: 'flex',
                  fontWeight: '600',
                  marginBottom: '8px',
                  alignItems: 'center',
                  gap: '6px'
                }}>
                  <UiIcon name="check" /> {t('notifications.whitelist_title')}
                </label>
                <p className={styles.muted} style={{ fontSize: '13px', marginBottom: '8px', marginTop: 0 }}><Trans i18nKey="notifications.whitelist_description" components={{ strong: <strong /> }} /></p>
                <textarea
                  value={whitelistText}
                  onChange={(e) => setWhitelistText(e.target.value)}
                  placeholder="Hi&#10;Help&#10;Emergency"
                  rows={4}
                  className={`${styles.textInput} ${styles.textInputAllow}`}
                  style={{
                    width: '100%',
                    padding: '10px',
                    fontFamily: 'monospace',
                    fontSize: '14px',
                    borderRadius: '6px',
                    resize: 'vertical'
                  }}
                />
              </div>

              {/* Blacklist */}
              <div>
                <label className={styles.blockLabel} style={{
                  display: 'flex',
                  fontWeight: '600',
                  marginBottom: '8px',
                  alignItems: 'center',
                  gap: '6px'
                }}>
                  <UiIcon name="blocked" /> {t('notifications.blacklist_title')}
                </label>
                <p className={styles.muted} style={{ fontSize: '13px', marginBottom: '8px', marginTop: 0 }}><Trans i18nKey="notifications.blacklist_description" components={{ strong: <strong /> }} /></p>
                <textarea
                  value={blacklistText}
                  onChange={(e) => setBlacklistText(e.target.value)}
                  placeholder="Test&#10;Copy&#10;Spam"
                  rows={4}
                  className={`${styles.textInput} ${styles.textInputBlock}`}
                  style={{
                    width: '100%',
                    padding: '10px',
                    fontFamily: 'monospace',
                    fontSize: '14px',
                    borderRadius: '6px',
                    resize: 'vertical'
                  }}
                />
              </div>
            </div>
          </div>
          )}
        </div>

        {/* Filter Priority Info — Meshtastic only (explains message-filter ordering) */}
        {caps.messageFilters && (
        <div className={styles.infoBox} style={{
          borderRadius: '8px',
          padding: '16px',
          marginBottom: '20px',
          fontSize: '14px'
        }}>
          <strong><UiIcon name="info" /> {t('notifications.filter_priority')}:</strong> {t('notifications.filter_priority_order')}
        </div>
        )}

        {/* Save Button */}
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button
            className="button button-primary"
            onClick={savePreferences}
            disabled={isSavingPreferences || numberScope.invalid}
            style={{ minWidth: '150px' }}
          >
            {isSavingPreferences ? t('common.saving') : <><UiIcon name="save" /> {t('notifications.save_preferences')}</>}
          </button>
        </div>
      </div>

      {/* ========================================
          SECTION 2: Web Push Configuration (only shown if enabled)
          ======================================== */}
      {preferences.enableWebPush && !('__TAURI__' in window) && (
      <div id="notif-webpush" className="settings-section">
        <h3><UiIcon name="companion" /> {t('notifications.webpush_config_title')}</h3>

        {/* HTTPS Warning */}
        {!isSecureContext && !isLocalhost && (
          <div className={styles.errorBox} style={{ padding: '15px', borderRadius: '8px', marginBottom: '20px' }}>
            <h4 className={styles.boxHeading} style={{ marginTop: 0 }}><UiIcon name="alert" /> {t('notifications.https_required')}</h4>
            <p>
              <strong>{t('notifications.https_required_text')}</strong>
            </p>
            <p>{t('notifications.https_enable_options')}</p>
            <ul style={{ paddingLeft: '20px', marginLeft: '0' }}>
              <li><strong>HTTPS:</strong> {t('notifications.https_option_ssl')}</li>
              <li><strong>Localhost:</strong> {t('notifications.https_option_localhost')}</li>
            </ul>
            <p>
              {t('notifications.current_connection')}: <strong>{window.location.protocol}//{window.location.host}</strong>
            </p>
            <p className={styles.errorDivider} style={{ marginTop: '12px', paddingTop: '12px' }}>
              <strong>{t('notifications.https_help_title')}</strong><br />
              {t('notifications.https_help_text')} <a
                href="https://github.com/Yeraze/meshmonitor/blob/main/docs/configuration/duckdns-https.md"
                target="_blank"
                rel="noopener noreferrer"
                className={styles.boxLink}
                style={{ textDecoration: 'underline' }}
              >
                {t('notifications.https_help_link')}
              </a>.
            </p>
          </div>
        )}

        {/* Browser Support */}
        <div style={{ marginBottom: '20px' }}>
          <h4>{t('notifications.browser_support')}</h4>
          <div className="info-grid">
            <div className="info-item">
              <strong>{t('notifications.notifications_api')}:</strong> <UiIcon name={'Notification' in window ? 'check' : 'error'} /> {('Notification' in window) ? t('notifications.supported') : t('notifications.not_supported')}
            </div>
            <div className="info-item">
              <strong>{t('notifications.service_workers')}:</strong> <UiIcon name={'serviceWorker' in navigator ? 'check' : 'error'} /> {('serviceWorker' in navigator) ? t('notifications.supported') : t('notifications.not_supported')}
            </div>
            <div className="info-item">
              <strong>{t('notifications.push_api')}:</strong> <UiIcon name={'PushManager' in window ? 'check' : 'error'} /> {('PushManager' in window) ? t('notifications.supported') : t('notifications.not_supported')}
            </div>
            <div className="info-item">
              <strong>{t('notifications.pwa_installed')}:</strong> <UiIcon name={isPWAInstalled ? 'check' : 'alert'} /> {isPWAInstalled ? t('common.yes') : t('notifications.pwa_not_installed')}
            </div>
            <div className="info-item">
              <strong>{t('notifications.permission')}:</strong>{' '}
              <UiIcon name={notificationPermission === 'granted' ? 'check' : notificationPermission === 'denied' ? 'error' : 'alert'} />{' '}
              {notificationPermission === 'granted' ? t('notifications.permission_granted') :
                notificationPermission === 'denied' ? t('notifications.permission_denied') :
                t('notifications.permission_not_requested')}
            </div>
            <div className="info-item">
              <strong>{t('notifications.subscription')}:</strong> <UiIcon name={isSubscribed ? 'check' : 'alert'} /> {isSubscribed ? t('notifications.subscribed') : t('notifications.not_subscribed')}
            </div>
          </div>
        </div>

        {/* iOS Instructions */}
        {!isPWAInstalled && (
          <div className={styles.warningBox} style={{ padding: '15px', borderRadius: '8px', marginBottom: '20px' }}>
            <h4 className={styles.boxHeading} style={{ marginTop: 0 }}><UiIcon name="companion" /> {t('notifications.ios_title')}</h4>
            <p>{t('notifications.ios_description')}</p>
            <ol style={{ paddingLeft: '20px', marginLeft: '0' }}>
              <li><strong>{t('notifications.https_required')}:</strong> {t('notifications.ios_step_https')}</li>
              <li>{t('notifications.ios_step_safari')}</li>
              <li>{t('notifications.ios_step_share')}</li>
              <li>{t('notifications.ios_step_add')}</li>
              <li>{t('notifications.ios_step_open')}</li>
              <li>{t('notifications.ios_step_return')}</li>
            </ol>
          </div>
        )}

        {/* Setup Notifications */}
        {isSupported && (
          <div>
            <h4>{t('notifications.setup_title')}</h4>
            <p>{t('notifications.setup_description')}</p>

            {/* Step 1: Request Permission */}
            <div style={{ marginBottom: '20px' }}>
              <h5>{t('notifications.step1_title')}</h5>
              {notificationPermission === 'default' && (
                <div>
                  <p>{t('notifications.step1_description')}</p>
                  <button
                    className="button button-primary"
                    onClick={requestNotificationPermission}
                  >
                    <UiIcon name="notifications" /> {t('notifications.enable_notifications')}
                  </button>
                </div>
              )}
              {notificationPermission === 'granted' && (
                <p><UiIcon name="check" /> {t('notifications.permission_granted')}</p>
              )}
              {notificationPermission === 'denied' && (
                <div className="error-message">
                  <p><UiIcon name="error" /> {t('notifications.permission_denied_message')}</p>
                  <p><strong>Chrome/Edge:</strong> {t('notifications.permission_fix_chrome')}</p>
                  <p><strong>Safari:</strong> {t('notifications.permission_fix_safari')}</p>
                </div>
              )}
            </div>

            {/* Step 2: Subscribe */}
            {notificationPermission === 'granted' && (
              <div style={{ marginBottom: '20px' }}>
                <h5>{t('notifications.step2_title')}</h5>
                {!isSubscribed && (
                  <div>
                    <p>{t('notifications.step2_description')}</p>
                    <button
                      className="button button-primary"
                      onClick={subscribeToNotifications}
                      disabled={isSubscribing}
                    >
                      {isSubscribing ? t('notifications.subscribing') : <><UiIcon name="download" /> {t('notifications.subscribe_button')}</>}
                    </button>
                    {debugInfo && (
                      <div className={styles.debugBox} style={{ marginTop: '10px', padding: '10px', borderRadius: '4px' }}>
                        <strong>{t('notifications.debug')}:</strong> <StatusIcon tone={debugInfo.tone} /> {debugInfo.message}
                      </div>
                    )}
                  </div>
                )}
                {isSubscribed && (
                  <div>
                    <p><UiIcon name="check" /> {t('notifications.subscribed_message')}</p>
                    <button
                      className="button button-secondary"
                      onClick={unsubscribeFromNotifications}
                      disabled={isSubscribing}
                    >
                      {isSubscribing ? t('notifications.unsubscribing') : <><UiIcon name="upload" /> {t('notifications.unsubscribe_button')}</>}
                    </button>
                  </div>
                )}
                {currentSourceId && otherSourcesCount > 0 && (
                  <p>{t('notifications.subscribed_other_sources', { count: otherSourcesCount })}</p>
                )}
                {hasBrowserSubscription && currentSourceId && (
                  <div style={{ marginTop: '10px' }}>
                    <button
                      className="button button-secondary"
                      onClick={() => { void unsubscribeFromAllSources(); }}
                      disabled={isSubscribing}
                    >
                      <UiIcon name="upload" /> {t('notifications.unsubscribe_all_button')}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Test Notifications */}
        {isAdmin && isSubscribed && (
          <div style={{ marginTop: '20px' }}>
            <h4>{t('notifications.test_title')}</h4>
            <p>{t('notifications.test_description')}</p>
            <button
              className="button button-secondary"
              onClick={sendTestNotification}
              disabled={!!testStatus}
            >
              <UiIcon name="test" /> {t('notifications.send_test')}
            </button>
            {testStatus && <div style={{ marginTop: '10px', fontWeight: 'bold' }}><StatusIcon tone={testStatus.tone} /> {testStatus.message}</div>}
          </div>
        )}

        {/* VAPID Configuration (Admin Only) */}
        {isAdmin && vapidStatus && (
          <div className={styles.divider} style={{ marginTop: '32px', paddingTop: '32px' }}>
            <h4>{t('notifications.vapid_title')}</h4>
            <div className="info-grid">
              <div className="info-item">
                <strong>{t('common.status')}:</strong> <UiIcon name={vapidStatus.configured ? 'check' : 'error'} /> {vapidStatus.configured ? t('notifications.configured') : t('notifications.not_configured')}
              </div>
              <div className="info-item">
                <strong>{t('notifications.active_subscriptions')}:</strong> {vapidStatus.subscriptionCount}
              </div>
              <div className="info-item">
                <strong>{t('notifications.public_key')}:</strong>
                <code style={{ fontSize: '10px', wordBreak: 'break-all' }}>
                  {vapidStatus.publicKey ? vapidStatus.publicKey.substring(0, 50) + '...' : t('notifications.not_set')}
                </code>
              </div>
            </div>

            <div style={{ marginTop: '20px' }}>
              <label>
                <strong>{t('notifications.contact_email')}:</strong>
                <input
                  type="text"
                  value={vapidSubject}
                  onChange={(e) => setVapidSubject(e.target.value)}
                  placeholder="mailto:admin@example.com"
                  style={{ width: '100%', padding: '8px', marginTop: '5px' }}
                />
              </label>
              <button
                className="button button-primary"
                onClick={updateVapidSubject}
                disabled={isUpdatingSubject}
                style={{ marginTop: '10px' }}
              >
                {isUpdatingSubject ? t('common.updating') : t('notifications.update_contact_email')}
              </button>
            </div>
          </div>
        )}
      </div>
      )}

      {/* ========================================
          SECTION 3: Apprise Configuration (only shown if enabled)
          ======================================== */}
      {preferences.enableApprise && (
      <div id="notif-apprise" className="settings-section">
        <h3><UiIcon name="notifications" /> {t('notifications.apprise_config_title')}</h3>
        <p className={styles.muted} style={{ marginBottom: '20px' }}><Trans i18nKey="notifications.apprise_config_description" components={{ strong: <strong /> }} /></p>

        <div className={styles.infoBox} style={{
          borderRadius: '8px',
          padding: '16px',
          marginBottom: '20px',
          fontSize: '14px'
        }}>
          <strong><UiIcon name="info" /> {t('notifications.about_apprise')}:</strong> {t('notifications.apprise_info')}
        </div>

        <div>
          <label style={{ display: 'block', marginBottom: '8px', fontWeight: '600' }}>
            {t('notifications.service_urls_label')}
          </label>
          <p className={styles.muted} style={{ fontSize: '13px', marginBottom: '12px' }}>
            {t('notifications.service_urls_description')}
          </p>
          <ul className={styles.muted} style={{ fontSize: '13px', marginBottom: '12px', paddingLeft: '20px' }}>
            <li><code>discord://webhook_id/webhook_token</code> - {t('notifications.example_discord')}</li>
            <li><code>slack://token_a/token_b/token_c</code> - {t('notifications.example_slack')}</li>
            <li><code>mailto://user:pass@gmail.com</code> - {t('notifications.example_email')}</li>
            <li><code>tgram://bot_token/chat_id</code> - {t('notifications.example_telegram')}</li>
          </ul>
          <p className={styles.muted} style={{ fontSize: '13px', marginBottom: '12px' }}>
            {t('notifications.see_docs')} <a
              href="https://github.com/caronc/apprise#supported-notifications"
              target="_blank"
              rel="noopener noreferrer"
              className={styles.link}
              style={{ textDecoration: 'underline' }}
            >
              {t('notifications.apprise_docs_link')}
            </a> {t('notifications.full_list')}.
          </p>
          <textarea
            value={appriseUrls}
            onChange={(e) => setAppriseUrls(e.target.value)}
            placeholder="discord://webhook_id/webhook_token&#10;slack://token_a/token_b/token_c&#10;mailto://user:pass@gmail.com"
            rows={8}
            className={styles.textInput}
            style={{
              width: '100%',
              padding: '12px',
              fontFamily: 'monospace',
              fontSize: '14px',
              borderRadius: '6px',
              resize: 'vertical'
            }}
          />
        </div>

        <div style={{ display: 'flex', gap: '12px', marginTop: '16px', alignItems: 'center' }}>
          <button
            className="button button-primary"
            onClick={saveAppriseUrls}
            disabled={isSavingApprise}
            style={{ minWidth: '150px' }}
          >
            {isSavingApprise ? t('common.saving') : <><UiIcon name="save" /> {t('notifications.save_config')}</>}
          </button>
          <button
            className="button button-secondary"
            onClick={testAppriseConnection}
            disabled={!!appriseTestStatus}
          >
            <UiIcon name="test" /> {t('notifications.send_test')}
          </button>
          {appriseTestStatus && (
            <div style={{ fontWeight: 'bold', marginLeft: '12px' }}><StatusIcon tone={appriseTestStatus.tone} /> {appriseTestStatus.message}</div>
          )}
        </div>

      </div>
      )}
      </div>
      </div>
    </div>
    </NumberInputScope>
  );
};

export default NotificationsTab;
