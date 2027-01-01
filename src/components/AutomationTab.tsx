import React from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import '../styles/settings.css';
import { SaveBarGroup } from '../contexts/SaveBarContext';
import { useAutomation } from '../contexts/AutomationContext';
import { useSettings } from '../contexts/SettingsContext';
import { DeviceInfo, Channel } from '../types/device';
import SectionNav from './SectionNav';
import { UiIcon } from './icons';
import sectionNavLayout from './SectionNav.module.css';
import { automationNavItems } from './search/configSections';
import { AutomationMeshWarning } from './AutomationMeshWarning';
import { AutomationTokenReference } from './AutomationTokenReference';
import { buildMeshtasticTokenGroups } from './meshtasticAutomationTokens';
import AirtimeCutoffSection from './AirtimeCutoffSection';
import AutoWelcomeSection from './AutoWelcomeSection';
import AutoFavoriteSection from './AutoFavoriteSection';
import AutoTracerouteSection from './AutoTracerouteSection';
import AutoLocalStatsSection from './AutoLocalStatsSection';
import AutoPingSection from './AutoPingSection';
import AutoHeapManagementSection from './AutoHeapManagementSection';
import RemoteAdminScannerSection from './RemoteAdminScannerSection';
import AutoTimeSyncSection from './AutoTimeSyncSection';
import AutoAcknowledgeSection from './AutoAcknowledgeSection';
import AutoAnnounceSection from './AutoAnnounceSection';
import AutoResponderSection from './AutoResponderSection';
import ForwardingSection from './forwarding/ForwardingSection';
import { useSource } from '../contexts/SourceContext';
import { useAuth } from '../contexts/AuthContext';
import { AutomationEngineNoteContext } from './shared/config/automationEngineNoteContext';
import AutoKeyManagementSection from './AutoKeyManagementSection';
import TimerTriggersSection from './TimerTriggersSection';
import GeofenceTriggersSection from './GeofenceTriggersSection';
import AutoDeleteByDistanceSection from './AutoDeleteByDistanceSection';
import IgnoredNodesSection from './IgnoredNodesSection';

interface AutomationTabProps {
  baseUrl: string;
  channels: Channel[];
  nodes: DeviceInfo[];
  currentNodeId: string;
  /** True when this source cannot transmit (TX disabled or MQTT); Forwarding goes read-only. */
  txDisabled?: boolean;
}

/**
 * AutomationTab hosts the per-source (Meshtastic) automation settings —
 * ~18 Auto*Section components under a shared SectionNav + SaveBarGroup.
 * All automation state comes from AutomationContext (useAutomation()); only
 * shared App state (baseUrl/channels/nodes/currentNodeId) is threaded as
 * props. Extracted from the inline `activeTab === 'automation'` render
 * block in App.tsx (#3962 5.4 PR6) — behavior-preserving.
 */
const AutomationTab: React.FC<AutomationTabProps> = ({ baseUrl, channels: rawChannels, nodes, currentNodeId, txDisabled = false }) => {
  const { t } = useTranslation();
  const { sourceId } = useSource();
  const { hasPermission } = useAuth();
  // #5807: UI gating only (the server enforces). Outside a SourceProvider
  // there is no source to check, so fall back to a grant on any source rather
  // than locking every section for non-admins in legacy views.
  const canWrite = hasPermission('automation', 'write', sourceId ? { sourceId } : { anySource: true });
  const canReadEngine = hasPermission('automations', 'read');
  // Every section below uses `name` only as a label and saves the id, so an
  // unnamed primary shows its modem preset in each picker (#7024).
  const channels = React.useMemo(
    () => rawChannels.map(c => ({ ...c, name: c.displayName || c.name })),
    [rawChannels],
  );
  const forwardingChannels = React.useMemo(
    () => channels.map(c => ({ index: c.id, name: c.name || '' })).sort((a, b) => a.index - b.index),
    [channels],
  );
  const forwardingNodes = React.useMemo(
    () => nodes
      .filter(n => typeof n.user?.id === 'string' && n.user.id !== currentNodeId)
      .map(n => ({ id: n.user!.id, label: `${n.user!.longName || n.user!.shortName || n.user!.id} (${n.user!.id})` }))
      .sort((a, b) => a.label.localeCompare(b.label)),
    [nodes, currentNodeId],
  );
  const {
    tracerouteIntervalMinutes,
    remoteLocalStatsIntervalMinutes,
    setTracerouteIntervalMinutes,
    setRemoteLocalStatsIntervalMinutes,
  } = useSettings();
  const {
    autoAckEnabled, setAutoAckEnabled,
    autoAckRegex, setAutoAckRegex,
    autoAckMessage, setAutoAckMessage,
    autoAckMessageDirect, setAutoAckMessageDirect,
    autoAckChannels, setAutoAckChannels,
    autoAckSkipIncompleteNodes, setAutoAckSkipIncompleteNodes,
    autoAckRespondToAutomation, setAutoAckRespondToAutomation,
    autoAckIgnoredNodes, setAutoAckIgnoredNodes,
    autoAckMatrix, setAutoAckMatrix,
    autoAckCooldownSeconds, setAutoAckCooldownSeconds,
    autoAckPreSendDelaySeconds, setAutoAckPreSendDelaySeconds,
    autoAckMaxAttempts, setAutoAckMaxAttempts,
    autoAckHopLimit, setAutoAckHopLimit,
    autoAckMaxResponses, setAutoAckMaxResponses,
    hopEmojiZeroHop, setHopEmojiZeroHop,
    hopEmojiMqtt, setHopEmojiMqtt,
    autoAckTestMessages, setAutoAckTestMessages,
    autoAnnounceEnabled, setAutoAnnounceEnabled,
    autoAnnounceIntervalHours, setAutoAnnounceIntervalHours,
    autoAnnounceMessage, setAutoAnnounceMessage,
    autoAnnounceChannelIndexes, setAutoAnnounceChannelIndexes,
    autoAnnounceHopLimit, setAutoAnnounceHopLimit,
    autoAnnounceSplitLongMessages, setAutoAnnounceSplitLongMessages,
    autoAnnounceOnStart, setAutoAnnounceOnStart,
    autoAnnounceUseSchedule, setAutoAnnounceUseSchedule,
    autoAnnounceSchedule, setAutoAnnounceSchedule,
    autoAnnounceNodeInfoEnabled, setAutoAnnounceNodeInfoEnabled,
    autoAnnounceNodeInfoChannels, setAutoAnnounceNodeInfoChannels,
    autoAnnounceNodeInfoDelaySeconds, setAutoAnnounceNodeInfoDelaySeconds,
    autoWelcomeEnabled, setAutoWelcomeEnabled,
    autoWelcomeMessage, setAutoWelcomeMessage,
    autoWelcomeTarget, setAutoWelcomeTarget,
    autoWelcomeWaitForName, setAutoWelcomeWaitForName,
    autoWelcomeMaxHops, setAutoWelcomeMaxHops,
    autoWelcomeDelay, setAutoWelcomeDelay,
    autoResponderEnabled, setAutoResponderEnabled,
    autoResponderTriggers, setAutoResponderTriggers,
    autoResponderSkipIncompleteNodes, setAutoResponderSkipIncompleteNodes,
    autoResponderRespondToAutomation, setAutoResponderRespondToAutomation,
    autoKeyManagementEnabled, setAutoKeyManagementEnabled,
    autoKeyManagementIntervalMinutes, setAutoKeyManagementIntervalMinutes,
    autoKeyManagementMaxExchanges, setAutoKeyManagementMaxExchanges,
    autoKeyManagementAutoPurge, setAutoKeyManagementAutoPurge,
    autoKeyManagementImmediatePurge, setAutoKeyManagementImmediatePurge,
    timerTriggers, setTimerTriggers,
    geofenceTriggers, setGeofenceTriggers,
    autoDeleteByDistanceEnabled, setAutoDeleteByDistanceEnabled,
    autoDeleteByDistanceIntervalHours, setAutoDeleteByDistanceIntervalHours,
    autoDeleteByDistanceThresholdKm, setAutoDeleteByDistanceThresholdKm,
    autoDeleteByDistanceLat, setAutoDeleteByDistanceLat,
    autoDeleteByDistanceLon, setAutoDeleteByDistanceLon,
    autoDeleteByDistanceAction, setAutoDeleteByDistanceAction,
  } = useAutomation();

  return (
    <AutomationEngineNoteContext.Provider value={canReadEngine}>
    <SaveBarGroup id="automation">
      <div className={`settings-tab ${sectionNavLayout.shell}`}>
        <SectionNav
          searchable
          searchPlaceholder={t('config_search.filter_automation', 'Search automations...')}
          searchLabel={t('config_search.filter_automation', 'Search automations...')}
          noMatchesLabel={t('config_search.no_sections', 'No matching sections')}
          items={automationNavItems(t)}
        />
        <div className={`settings-content ${sectionNavLayout.body}`}>
          <AutomationMeshWarning />
          <AutomationTokenReference
            title={t('automation.tokens.title', 'Available message tokens')}
            intro={t(
              'automation.tokens.intro',
              'These placeholders are substituted in the message templates below. Reply tokens only expand when responding to a received message.',
            )}
            groups={buildMeshtasticTokenGroups({
              replyTitle: t('automation.tokens.reply_title', 'When replying (Auto-Acknowledge, Auto-Responder)'),
              replyNote: t('automation.tokens.reply_note', 'Resolved from the message that triggered the reply.'),
              globalTitle: t('automation.tokens.global_title', 'Available everywhere'),
              globalNote: t('automation.tokens.global_note', 'Also work in Auto-Announce and Auto-Welcome.'),
            })}
            footer={
              <>
                {/* UiIcon, not a hardcoded emoji (#4173 review L30). */}
                <UiIcon name="info" size={14} />{' '}
                {t('automation.tokens.engine_tip', 'Want maximum flexibility? Try the')}{' '}
                <Link to="/automations" style={{ color: 'var(--color-accent-alt)', fontWeight: 'bold' }}>
                  {t('automation.engine_link', 'Automation Engine')}
                </Link>{' '}
                {t('automation.tokens.engine_tip2', '— build global “when this happens, do that” workflows across every source.')}
              </>
            }
          />
          <div id="airtime-cutoff">
            <AirtimeCutoffSection baseUrl={baseUrl} />
          </div>
          <div id="auto-welcome">
            <AutoWelcomeSection
              enabled={autoWelcomeEnabled}
              message={autoWelcomeMessage}
              target={autoWelcomeTarget}
              waitForName={autoWelcomeWaitForName}
              maxHops={autoWelcomeMaxHops}
              delay={autoWelcomeDelay}
              channels={channels}
              baseUrl={baseUrl}
              onEnabledChange={setAutoWelcomeEnabled}
              onMessageChange={setAutoWelcomeMessage}
              onTargetChange={setAutoWelcomeTarget}
              onWaitForNameChange={setAutoWelcomeWaitForName}
              onMaxHopsChange={setAutoWelcomeMaxHops}
              onDelayChange={setAutoWelcomeDelay}
            />
          </div>
          <div id="auto-favorite">
            <AutoFavoriteSection baseUrl={baseUrl} />
          </div>
          <div id="auto-traceroute">
            <AutoTracerouteSection
              intervalMinutes={tracerouteIntervalMinutes}
              baseUrl={baseUrl}
              onIntervalChange={setTracerouteIntervalMinutes}
            />
          </div>
          <div id="auto-localstats">
            <AutoLocalStatsSection
              intervalMinutes={remoteLocalStatsIntervalMinutes}
              baseUrl={baseUrl}
              onIntervalChange={setRemoteLocalStatsIntervalMinutes}
            />
          </div>
          <div id="auto-ping">
            <AutoPingSection
              baseUrl={baseUrl}
            />
          </div>
          <div id="auto-heap-management">
            <AutoHeapManagementSection baseUrl={baseUrl} />
          </div>
          <div id="remote-admin-scanner">
            <RemoteAdminScannerSection
              baseUrl={baseUrl}
            />
          </div>
          <div id="auto-time-sync">
            <AutoTimeSyncSection
              baseUrl={baseUrl}
            />
          </div>
          <div id="auto-acknowledge">
            <AutoAcknowledgeSection
              enabled={autoAckEnabled}
              regex={autoAckRegex}
              message={autoAckMessage}
              messageDirect={autoAckMessageDirect}
              channels={channels}
              enabledChannels={autoAckChannels}
              skipIncompleteNodes={autoAckSkipIncompleteNodes}
              respondToAutomation={autoAckRespondToAutomation}
              ignoredNodes={autoAckIgnoredNodes}
              matrix={autoAckMatrix}
              testMessages={autoAckTestMessages}
              cooldownSeconds={autoAckCooldownSeconds}
              onCooldownSecondsChange={setAutoAckCooldownSeconds}
              preSendDelaySeconds={autoAckPreSendDelaySeconds}
              onPreSendDelaySecondsChange={setAutoAckPreSendDelaySeconds}
              maxAttempts={autoAckMaxAttempts}
              onMaxAttemptsChange={setAutoAckMaxAttempts}
              hopLimit={autoAckHopLimit}
              maxResponses={autoAckMaxResponses}
              onMaxResponsesChange={setAutoAckMaxResponses}
              hopEmojiZeroHop={hopEmojiZeroHop}
              onHopEmojiZeroHopChange={setHopEmojiZeroHop}
              hopEmojiMqtt={hopEmojiMqtt}
              onHopEmojiMqttChange={setHopEmojiMqtt}
              onHopLimitChange={setAutoAckHopLimit}
              baseUrl={baseUrl}
              onEnabledChange={setAutoAckEnabled}
              onRegexChange={setAutoAckRegex}
              onMessageChange={setAutoAckMessage}
              onMessageDirectChange={setAutoAckMessageDirect}
              onChannelsChange={setAutoAckChannels}
              onSkipIncompleteNodesChange={setAutoAckSkipIncompleteNodes}
              onRespondToAutomationChange={setAutoAckRespondToAutomation}
              onIgnoredNodesChange={setAutoAckIgnoredNodes}
              onMatrixChange={setAutoAckMatrix}
              onTestMessagesChange={setAutoAckTestMessages}
              canWrite={canWrite}
              receiveOnly={txDisabled}
            />
          </div>
          <div id="auto-announce">
            <AutoAnnounceSection
              enabled={autoAnnounceEnabled}
              intervalHours={autoAnnounceIntervalHours}
              message={autoAnnounceMessage}
              channelIndexes={autoAnnounceChannelIndexes}
              announceOnStart={autoAnnounceOnStart}
              useSchedule={autoAnnounceUseSchedule}
              schedule={autoAnnounceSchedule}
              channels={channels}
              baseUrl={baseUrl}
              onEnabledChange={setAutoAnnounceEnabled}
              onIntervalChange={setAutoAnnounceIntervalHours}
              onMessageChange={setAutoAnnounceMessage}
              onChannelIndexesChange={setAutoAnnounceChannelIndexes}
              hopLimit={autoAnnounceHopLimit}
              onHopLimitChange={setAutoAnnounceHopLimit}
              splitLongMessages={autoAnnounceSplitLongMessages}
              onSplitLongMessagesChange={setAutoAnnounceSplitLongMessages}
              onAnnounceOnStartChange={setAutoAnnounceOnStart}
              onUseScheduleChange={setAutoAnnounceUseSchedule}
              onScheduleChange={setAutoAnnounceSchedule}
              nodeInfoEnabled={autoAnnounceNodeInfoEnabled}
              nodeInfoChannels={autoAnnounceNodeInfoChannels}
              nodeInfoDelaySeconds={autoAnnounceNodeInfoDelaySeconds}
              onNodeInfoEnabledChange={setAutoAnnounceNodeInfoEnabled}
              onNodeInfoChannelsChange={setAutoAnnounceNodeInfoChannels}
              onNodeInfoDelayChange={setAutoAnnounceNodeInfoDelaySeconds}
              canWrite={canWrite}
              receiveOnly={txDisabled}
            />
          </div>
          <div id="auto-responder">
            <AutoResponderSection
              enabled={autoResponderEnabled}
              triggers={autoResponderTriggers}
              channels={channels}
              skipIncompleteNodes={autoResponderSkipIncompleteNodes}
              respondToAutomation={autoResponderRespondToAutomation}
              baseUrl={baseUrl}
              onEnabledChange={setAutoResponderEnabled}
              onTriggersChange={setAutoResponderTriggers}
              onSkipIncompleteNodesChange={setAutoResponderSkipIncompleteNodes}
              onRespondToAutomationChange={setAutoResponderRespondToAutomation}
              canWrite={canWrite}
              receiveOnly={txDisabled}
            />
          </div>
          {sourceId && (
            <div id="forwarding">
              <ForwardingSection
                baseUrl={baseUrl}
                sourceId={sourceId}
                channels={forwardingChannels}
                nodes={forwardingNodes}
                receiveOnly={txDisabled}
              />
            </div>
          )}
          <div id="auto-key-management">
            <AutoKeyManagementSection
              enabled={autoKeyManagementEnabled}
              intervalMinutes={autoKeyManagementIntervalMinutes}
              maxExchanges={autoKeyManagementMaxExchanges}
              autoPurge={autoKeyManagementAutoPurge}
              immediatePurge={autoKeyManagementImmediatePurge}
              baseUrl={baseUrl}
              onEnabledChange={setAutoKeyManagementEnabled}
              onIntervalChange={setAutoKeyManagementIntervalMinutes}
              onMaxExchangesChange={setAutoKeyManagementMaxExchanges}
              onAutoPurgeChange={setAutoKeyManagementAutoPurge}
              onImmediatePurgeChange={setAutoKeyManagementImmediatePurge}
            />
          </div>
          <div id="timer-triggers">
            <TimerTriggersSection
              triggers={timerTriggers}
              channels={channels}
              baseUrl={baseUrl}
              onTriggersChange={setTimerTriggers}
              canWrite={canWrite}
              receiveOnly={txDisabled}
            />
          </div>
          <div id="geofence-triggers">
            <GeofenceTriggersSection
              triggers={geofenceTriggers}
              channels={channels}
              nodes={nodes}
              baseUrl={baseUrl}
              onTriggersChange={setGeofenceTriggers}
            />
          </div>
          <div id="auto-delete-by-distance">
            <AutoDeleteByDistanceSection
              enabled={autoDeleteByDistanceEnabled}
              intervalHours={autoDeleteByDistanceIntervalHours}
              thresholdKm={autoDeleteByDistanceThresholdKm}
              homeLat={autoDeleteByDistanceLat}
              homeLon={autoDeleteByDistanceLon}
              localNodeLat={currentNodeId ? nodes.find((n: DeviceInfo) => n.user?.id === currentNodeId)?.position?.latitude : undefined}
              localNodeLon={currentNodeId ? nodes.find((n: DeviceInfo) => n.user?.id === currentNodeId)?.position?.longitude : undefined}
              baseUrl={baseUrl}
              onEnabledChange={setAutoDeleteByDistanceEnabled}
              onIntervalChange={setAutoDeleteByDistanceIntervalHours}
              onThresholdChange={setAutoDeleteByDistanceThresholdKm}
              onHomeLatChange={setAutoDeleteByDistanceLat}
              onHomeLonChange={setAutoDeleteByDistanceLon}
              action={autoDeleteByDistanceAction}
              onActionChange={setAutoDeleteByDistanceAction}
            />
          </div>
          <div id="ignored-nodes">
            <IgnoredNodesSection
              baseUrl={baseUrl}
            />
          </div>
        </div>
      </div>
    </SaveBarGroup>
    </AutomationEngineNoteContext.Provider>
  );
};

export default AutomationTab;
