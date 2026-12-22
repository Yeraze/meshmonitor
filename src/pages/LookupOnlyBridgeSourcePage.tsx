/**
 * LookupOnlyBridgeSourcePage — the Classic page for a lookup-only MQTT bridge
 * (#6843).
 *
 * A lookup-only bridge (#6800) has no radio, never sends, and stays out of
 * every view: its one job is to hold NodeInfo for enrichment. Before this page
 * it fell through to the Meshtastic `<App />` shell with no source type, which
 * showed Device Configuration, the radio and module pages, the TX-disabled
 * banner and the map/messages/nodes tabs, and hid the bridge settings, so the
 * source could not be switched back.
 *
 * This page shows only the bridge's status and its MQTT bridge settings
 * (connection, topics, lookup-only and retention). Every other URL under the
 * source redirects to `settings`.
 */

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useNavigate, useParams } from 'react-router-dom';
import { SettingsProvider } from '../contexts/SettingsContext';
import { ToastProvider } from '../components/ToastContainer';
import { SaveBarProvider } from '../contexts/SaveBarContext';
import { SaveBar } from '../components/SaveBar';
import { useAuth } from '../contexts/AuthContext';
import { useSource } from '../contexts/SourceContext';
import { useShellEmbedded } from '../contexts/ShellContext';
import { useSourceStatuses } from '../hooks/useDashboardData';
import LoginModal from '../components/LoginModal';
import UserMenu from '../components/UserMenu';
import { UiIcon } from '../components/icons';
import { MqttBridgeConfigurationView } from '../components/MQTT/MqttBridgeConfigurationView';
import { LOOKUP_ONLY_ACTIVE_WINDOW_HOURS } from '../utils/lookupOnlySource';
import { MQTT_BRIDGE_SETTINGS_HASH } from '../utils/tabHashRedirect';
import '../components/AppHeader/AppHeader.css';
import topbarStyles from './SourcePageTopbar.module.css';
import styles from './LookupOnlyBridgeSourcePage.module.css';
import WorkspaceBanner from '../components/WorkspaceBanner/WorkspaceBanner';

/** The one page a lookup-only source has: `/source/<id>/settings`. */
const SETTINGS_PATH = /^settings\/?$/;

function LookupOnlyBridgeInner() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { '*': splat = '' } = useParams<{ '*': string }>();
  const { sourceId, sourceName } = useSource();
  const { authStatus } = useAuth();
  const isAuthenticated = authStatus?.authenticated ?? false;
  // Inside the Workspace shell (#6365) the shell draws the topbar.
  const embedded = useShellEmbedded();
  const [showLogin, setShowLogin] = useState(false);
  const statuses = useSourceStatuses(sourceId ? [sourceId] : []);

  if (!sourceId) return null;
  // Map, messages, nodes, device config: none of them exist for this source.
  if (!SETTINGS_PATH.test(splat)) {
    return <Navigate replace to={`/source/${encodeURIComponent(sourceId)}/settings#${MQTT_BRIDGE_SETTINGS_HASH}`} />;
  }

  const status = statuses.get(sourceId) as
    | ({
        connected?: boolean;
        upstreamConnected?: boolean;
        nodeCount?: number;
        activeNodeCount?: number;
        /** #6800 Phase 2B: per-broker state of the extra brokers. */
        additionalUpstreams?: Array<{ connected?: boolean }>;
      } & Record<string, unknown>)
    | null
    | undefined;
  const extraBrokers = Array.isArray(status?.additionalUpstreams) ? status.additionalUpstreams : [];
  const brokersUp = (status?.upstreamConnected ? 1 : 0) + extraBrokers.filter((u) => u?.connected === true).length;

  return (
    <div className="dashboard-page">
      {!embedded && (
        <header className="dashboard-topbar">
          <button
            className="back-to-sources-btn"
            onClick={() => navigate('/', { state: { showList: true } })}
            title={t('source.sidebar.open_sources', 'Sources')}
          >
            <UiIcon name="back" size={16} /> {t('unified.back_to_sources', 'Sources')}
          </button>
          <div className={`dashboard-topbar-logo ${topbarStyles.logo}`}>
            {sourceName && (
              <span className={`dashboard-topbar-title ${topbarStyles.title}`} title={sourceName}>{sourceName}</span>
            )}
          </div>
          <div className="dashboard-topbar-actions">
            {isAuthenticated ? (
              <UserMenu />
            ) : (
              <button className="dashboard-signin-btn" onClick={() => setShowLogin(true)}>
                {t('source.topbar.sign_in')}
              </button>
            )}
          </div>
        </header>
      )}
      <WorkspaceBanner inline />

      <div className={styles.scroller}>
        <main className={styles.page}>
          <section className={styles.summary} aria-label={t('lookup_only_page.status_label', 'Bridge status')}>
            <span className={styles.badge}>{t('source.lookup_only_badge', 'Lookup-only')}</span>
            <p className={styles.intro}>
              {t(
                'lookup_only_page.intro',
                'This bridge is a lookup-only reference feed. It has no radio, sends nothing, and has no map, node or message views: it only stores NodeInfo that fills in nodes your other sources hear.',
              )}
            </p>
            {status && (
              <ul className={styles.stats} data-testid="lookup-only-status">
                <li>
                  <span className={styles.dot} data-on={status.connected === true || undefined} aria-hidden="true" />
                  {status.connected ? t('source.status_connected', 'Connected') : t('source.status_disconnected', 'Disconnected')}
                </li>
                {extraBrokers.length > 0 && (
                  <li data-testid="lookup-only-brokers">
                    {t('lookup_only_page.brokers_connected', 'Brokers connected: {{up}} of {{total}}', {
                      up: brokersUp,
                      total: extraBrokers.length + 1,
                    })}
                  </li>
                )}
                {typeof status.nodeCount === 'number' && (
                  <li>{t('lookup_only_page.node_count', 'Reference nodes: {{count}}', { count: status.nodeCount })}</li>
                )}
                {typeof status.activeNodeCount === 'number' && (
                  <li title={t('lookup_only_page.active_title', 'Nodes send NodeInfo about every 3 hours, so this counts the last {{hours}} hours.', { hours: LOOKUP_ONLY_ACTIVE_WINDOW_HOURS })}>
                    {t('lookup_only_page.active_count', 'Updated in the last {{hours}} h: {{count}}', {
                      count: status.activeNodeCount,
                      hours: LOOKUP_ONLY_ACTIVE_WINDOW_HOURS,
                    })}
                  </li>
                )}
              </ul>
            )}
          </section>
          <MqttBridgeConfigurationView sourceId={sourceId} />
        </main>
      </div>
      <SaveBar />
      <LoginModal isOpen={showLogin} onClose={() => setShowLogin(false)} />
    </div>
  );
}

export default function LookupOnlyBridgeSourcePage() {
  return (
    <SettingsProvider>
      <ToastProvider>
        <SaveBarProvider>
          <LookupOnlyBridgeInner />
        </SaveBarProvider>
      </ToastProvider>
    </SettingsProvider>
  );
}
