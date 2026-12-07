import React from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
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
import { MeshCoreAutoDeleteByDistanceSection } from './MeshCoreAutoDeleteByDistanceSection';
import { MeshCoreTimeSyncSection } from './MeshCoreTimeSyncSection';
import { MeshCoreRemoteTelemetrySection } from './MeshCoreRemoteTelemetrySection';
import { MeshCoreAutoFavoriteSection } from './MeshCoreAutoFavoriteSection';
import { MeshCoreAutoWelcomeSection } from './MeshCoreAutoWelcomeSection';
import { MeshCoreFloodBudgetSection } from './MeshCoreFloodBudgetSection';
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

export const MeshCoreAutomationsView: React.FC<MeshCoreAutomationsViewProps> = ({ baseUrl, sourceId, receiveOnly = false, isCompanionSource = false }) => {
  const { t } = useTranslation();
  const { hasPermission } = useAuth();
  const canReadEngine = hasPermission('automations', 'read');
  const numberScope = useNumberInputScope();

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

      {/* Daily automatic-flood budget (#6748), shared by every automatic flood. */}
      <div id="meshcore-automation-flood-budget">
        <MeshCoreFloodBudgetSection baseUrl={baseUrl} sourceId={sourceId} />
      </div>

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
