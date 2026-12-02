/**
 * ReticulumPage — multi-pane Reticulum monitor view (#3960 Phase 1b WP2).
 *
 * Layout (mirrors `MeshCorePage`):
 *   ┌─ status bar (connected / mode / counts) ─────────┐
 *   ├─┬──────────────────────────────────────────────────┤
 *   │ │  ReticulumSubToolbar  │  current view            │
 *   │ │  (narrow, expandable) │  (destinations/dms/       │
 *   │ │                       │   interfaces/info/       │
 *   │ │                       │   settings)               │
 *   └─┴──────────────────────────────────────────────────┘
 *
 * Talks to /api/sources/:id/reticulum/* via `useReticulum` (WP1, extended
 * Phase 2 WP5 with LXMF conversations/messages). The view slots below are
 * stubs turned real components across several work packages: WP3
 * (`ReticulumDestinationsView`), WP4 (`ReticulumInterfacesView`), and WP5
 * (`ReticulumInfoView`, `ReticulumSettingsView`, `ReticulumDmsView`) drop
 * their real components into the marked seams without needing to touch this
 * file's structure.
 */
import React, { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useReticulum } from './hooks/useReticulum';
import { ReticulumSubToolbar } from './ReticulumSubToolbar';
import { SourceNavLayout } from '../nav/SourceNavLayout';
import { useShellEmbedded } from '../../contexts/ShellContext';
import { readSidebarPinned, useSidebarPin } from '../nav/useSidebarPin';
import { ReticulumDestinationsView } from './ReticulumDestinationsView';
import { ReticulumInterfacesView } from './ReticulumInterfacesView';
import { ReticulumDmsView } from './ReticulumDmsView';
import { ReticulumInfoView } from './ReticulumInfoView';
import { ReticulumSettingsView } from './ReticulumSettingsView';
import { ReticulumMap } from './ReticulumMap';
import { ReticulumConfigurationView } from './ReticulumConfigurationView';
import { ReticulumPathsView } from './ReticulumPathsView';
import type { ReticulumStatus, ReticulumView, ReticulumInterfaceRow } from '../../types/reticulum';
import { UiIcon } from '../icons';
import { useAuth } from '../../contexts/AuthContext';
import { usePushNotificationNavigation } from '../../hooks/usePushNotificationNavigation';
import styles from './ReticulumPage.module.css';

const NotificationsTab = lazy(() => import('../NotificationsTab'));

interface ReticulumPageProps {
  baseUrl: string;
  /** Source UUID — routes the hook through /api/sources/:id/reticulum/*. */
  sourceId: string;
  /** When false, the hook is disabled (no polling). Used for permission gating. */
  enabled?: boolean;
  /** When provided, the parent renders its own connection chip (see
   *  `ReticulumSourcePage`'s topbar) and can mirror this page's status. */
  onStatusChange?: (status: ReticulumStatus | null) => void;
  /** When provided, mirrors the polled interface list to the parent so the
   *  source header can read the live RNode gauges (battery / Ch / Air, #6120). */
  onInterfacesChange?: (interfaces: ReticulumInterfaceRow[]) => void;
  /** Controlled view (the Workspace shell drives it from the URL, #6365). Omit for local state. */
  view?: ReticulumView;
  /** Called with every view the page asks for, controlled or not. */
  onViewChange?: (view: ReticulumView) => void;
}

export const ReticulumPage: React.FC<ReticulumPageProps> = ({ baseUrl, sourceId, enabled, onStatusChange, onInterfacesChange, view: viewProp, onViewChange }) => {
  const { t } = useTranslation();
  const {
    status, destinations, interfaces, loading, error, refresh, toggleFavorite,
    conversations, conversationsLoading, activePeerHash, messages, messagesLoading, hasMoreMessages,
    loadConversation, loadMoreMessages, sendMessage, sendFailure, identity,
    deleteConversation, hideConversation,
    blockedDestinations, blockDestination, unblockDestination,
    paths, probeResult, probingHash, probe, remoteStatus, remoteStatusLoading, queryRemoteStatus,
  } = useReticulum({ sourceId, enabled });

  const { authStatus, hasPermission } = useAuth();
  // Same grant the send route checks (messages:write on this source).
  const canSend = hasPermission('messages', 'write', { sourceId });
  const authenticated = authStatus?.authenticated === true;
  // Delete/hide routes also require a signed-in user (#6741).
  const canManageConversations = canSend && authenticated;
  // #6743: block/unblock uses the same grant (messages:write + signed in).
  const blockedHashes = useMemo(
    () => new Set(blockedDestinations.map(b => b.destinationHash.toLowerCase())),
    [blockedDestinations],
  );
  const isAdmin = authStatus?.user?.isAdmin ?? false;
  const showNotifications = authenticated;
  const [localView, setLocalView] = useState<ReticulumView>('destinations');
  const view = viewProp ?? localView;
  const setView = useCallback((next: ReticulumView) => {
    if (viewProp === undefined) setLocalView(next);
    onViewChange?.(next);
  }, [viewProp, onViewChange]);
  // Inside the Workspace shell the shell's sidebar replaces this page's nav.
  const embedded = useShellEmbedded();
  // Same Pin sidebar behaviour as the Meshtastic and MeshCore sidebars
  // (#5481/#6118): one global pin, the nav starts expanded when pinned, and an
  // unpinned nav collapses after a nav click.
  const { isPinned: navPinned, togglePin: toggleNavPin } = useSidebarPin();
  const [toolbarExpanded, setToolbarExpanded] = useState(readSidebarPinned);
  const selectView = useCallback((next: ReticulumView) => {
    setView(next);
    if (!navPinned) setToolbarExpanded(false);
  }, [navPinned, setView]);
  const handleToggleNavPin = useCallback(() => {
    if (toggleNavPin()) setToolbarExpanded(true);
  }, [toggleNavPin]);

  // Notification click-through (#6341): open the DM the push was about.
  // Payloads for another source are left alone.
  const { pendingNavigation, clearPendingNavigation } = usePushNotificationNavigation();
  useEffect(() => {
    if (!pendingNavigation) return;
    if (pendingNavigation.sourceId && pendingNavigation.sourceId !== sourceId) return;
    if (pendingNavigation.type === 'dm' && pendingNavigation.senderNodeId) {
      setView('dms');
      void loadConversation(pendingNavigation.senderNodeId);
    }
    clearPendingNavigation();
  }, [pendingNavigation, sourceId, loadConversation, clearPendingNavigation, setView]);

  // #6710: open a DM with a destination, even one with no messages yet.
  const startConversation = useCallback((hash: string) => {
    setView('dms');
    void loadConversation(hash);
  }, [loadConversation, setView]);

  // A signed-out viewer cannot stay on the hidden tab.
  const activeView: ReticulumView = view === 'notifications' && !showNotifications ? 'destinations' : view;

  useEffect(() => {
    onStatusChange?.(status);
  }, [status, onStatusChange]);

  useEffect(() => {
    onInterfacesChange?.(interfaces);
  }, [interfaces, onInterfacesChange]);

  const connected = status?.connected ?? false;

  return (
    <div className={styles.page}>
      <div className={styles.statusBar}>
        <div className={styles.statusBarLeft}>
          <span className={`${styles.statusDot} ${connected ? styles.statusDotConnected : ''}`} />
          <span className={styles.statusText}>
            {status === null
              ? t('reticulum.status.connecting', 'Connecting…')
              : connected
                ? t('reticulum.status.connected', 'Connected')
                : t('reticulum.status.disconnected', 'Disconnected')}
          </span>
          {status?.mode && (
            <span className={styles.statusMeta}>{status.mode}</span>
          )}
          {status && (
            <span className={styles.statusMeta}>
              {t('reticulum.status.counts', '{{destinations}} destinations · {{interfaces}} interfaces', {
                destinations: status.destinationCount,
                interfaces: status.interfaceCount,
              })}
            </span>
          )}
        </div>
        <div className={styles.statusBarRight}>
          <button onClick={() => void refresh()} disabled={loading} title={t('common.refresh', 'Refresh')}>
            <UiIcon name="refresh" size={14} />
          </button>
        </div>
      </div>

      {error && (
        <div className={styles.errorBar}>
          <span>{error}</span>
          <button onClick={() => void refresh()}>{t('common.retry', 'Retry')}</button>
        </div>
      )}

      {/* Shared with MeshCorePage: SourceNavLayout owns the nav + content row,
          including the phone flip that docks the nav as a bottom bar. */}
      <SourceNavLayout
        contentClassName={styles.content}
        nav={embedded ? null : (
          <ReticulumSubToolbar
            view={activeView}
            onSelect={selectView}
            expanded={toolbarExpanded}
            onToggleExpanded={() => setToolbarExpanded(v => !v)}
            pinned={navPinned}
            onTogglePin={handleToggleNavPin}
            sourceMode={status?.mode ?? null}
            showNotifications={showNotifications}
          />
        )}
      >
        {activeView === 'destinations' && (
          <ReticulumDestinationsView
            destinations={destinations}
            onToggleFavorite={toggleFavorite}
            loading={loading}
            sourceId={sourceId}
            onStartConversation={canSend ? startConversation : undefined}
            onBlockDestination={canManageConversations ? blockDestination : undefined}
            onUnblockDestination={canManageConversations ? unblockDestination : undefined}
            blockedHashes={blockedHashes}
          />
        )}
        {activeView === 'dms' && (
          <ReticulumDmsView
            sourceId={sourceId}
            conversations={conversations}
            conversationsLoading={conversationsLoading}
            activePeerHash={activePeerHash}
            messages={messages}
            messagesLoading={messagesLoading}
            hasMoreMessages={hasMoreMessages}
            identity={identity}
            destinations={destinations}
            onSelectConversation={loadConversation}
            onLoadMoreMessages={loadMoreMessages}
            onSend={sendMessage}
            canStartConversation={canSend}
            sendFailure={sendFailure}
            onDeleteConversation={canManageConversations ? deleteConversation : undefined}
            onHideConversation={canManageConversations ? hideConversation : undefined}
            onBlockDestination={canManageConversations ? blockDestination : undefined}
            onUnblockDestination={canManageConversations ? unblockDestination : undefined}
            blockedHashes={blockedHashes}
          />
        )}
        {activeView === 'interfaces' && (
          <ReticulumInterfacesView
            interfaces={interfaces}
            baseUrl={baseUrl}
            sourceId={sourceId}
            loading={loading}
          />
        )}
        {activeView === 'paths' && (
          <ReticulumPathsView
            paths={paths}
            loading={loading}
            probeResult={probeResult}
            probingHash={probingHash}
            onProbe={probe}
            remoteStatus={remoteStatus}
            remoteStatusLoading={remoteStatusLoading}
            onQueryRemoteStatus={queryRemoteStatus}
          />
        )}
        {activeView === 'map' && (
          <ReticulumMap destinations={destinations} paths={paths} loading={loading} />
        )}
        {activeView === 'configuration' && (
          <ReticulumConfigurationView sourceId={sourceId} showRadio={status?.mode === 'own'} />
        )}
        {activeView === 'info' && (
          <ReticulumInfoView status={status} interfaces={interfaces} loading={loading} />
        )}
        {activeView === 'settings' && (
          <ReticulumSettingsView
            sourceId={sourceId}
            blockedDestinations={blockedDestinations}
            destinations={destinations}
            onUnblockDestination={canManageConversations ? unblockDestination : undefined}
          />
        )}
        {activeView === 'notifications' && (
          <Suspense fallback={null}>
            <NotificationsTab isAdmin={isAdmin} />
          </Suspense>
        )}
      </SourceNavLayout>
    </div>
  );
};

export default ReticulumPage;
