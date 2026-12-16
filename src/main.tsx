// CRITICAL: This must be the FIRST import to ensure API base URL is set
// before any other modules are loaded
import { appBasename } from './init';

// Reload once when a lazy chunk fails to load after a redeploy (see
// chunkReload.ts). Installed first, before any lazy page can be requested.
import { installChunkReloadHandler } from './utils/chunkReload';
if (typeof window !== 'undefined') {
  installChunkReloadHandler({
    target: window,
    getStorage: () => window.sessionStorage,
    reload: () => window.location.reload(),
  });
}
// Before first paint, so the top bars never render inside iOS 27's
// home-screen status-bar blur (#5286).
import { applyIosStandaloneBlurGap } from './utils/iosStandaloneBlurGap';
if (typeof window !== 'undefined') {
  applyIosStandaloneBlurGap();
}
// Initialize i18n after init.ts sets the base URL
import './config/i18n';
import React, { Suspense, lazy } from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter, Routes, Route, Navigate, useParams } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { ReactQueryDevtools } from '@tanstack/react-query-devtools';
import { queryClient } from './config/queryClient.ts';
// Every page's CSS, eagerly and in pre-split order (see vite.config.ts).
// Must stay where the page imports used to be: ahead of index.css and the
// contexts below, which is where the old static graph placed page CSS.
import './eagerStyles.ts';
import RouteLoading from './components/RouteLoading/RouteLoading.tsx';
import ErrorBoundary from './components/common/ErrorBoundary.tsx';
import { AppErrorScreen } from './components/common/AppErrorScreen.tsx';
import { useDashboardSources } from './hooks/useDashboardData';
import './index.css';
import { AuthProvider } from './contexts/AuthContext';
import { CsrfProvider } from './contexts/CsrfContext';
import { WebSocketProvider } from './contexts/WebSocketContext';
import { SettingsProvider } from './contexts/SettingsContext';
import { installKeyboardInsetsObserver } from './utils/keyboardInsets';
import LayoutGate from './workspace/LayoutGate';
import { renderSourceApp, type SourcePages } from './sourceDispatch';

// Every page is its own lazy chunk, so a visit loads only the page it lands
// on rather than the whole app in one ~4 MB `main` bundle. Chunks reference
// each other by relative URL (see `renderBuiltUrl` in vite.config.ts), so they
// resolve under a BASE_URL subpath. A chunk that 404s after a redeploy is
// caught by the `vite:preloadError` handler above.
const App = lazy(() => import('./App.tsx'));
const PacketMonitorPage = lazy(() => import('./pages/PacketMonitorPage.tsx'));
const PrivacyDocumentPage = lazy(() => import('./pages/PrivacyDocumentPage.tsx'));
const DashboardPage = lazy(() => import('./pages/DashboardPage.tsx'));
const MapAnalysisPage = lazy(() => import('./pages/MapAnalysisPage.tsx'));
const ReportsPage = lazy(() => import('./pages/ReportsPage.tsx'));
const AutomationsPage = lazy(() => import('./components/automations/AutomationsPage.tsx'));
const UnifiedMessagesPage = lazy(() => import('./pages/UnifiedMessagesPage.tsx'));
const UnifiedTelemetryPage = lazy(() => import('./pages/UnifiedTelemetryPage.tsx'));
const UnifiedPacketMonitorPage = lazy(() => import('./pages/UnifiedPacketMonitorPage.tsx'));
const GlobalSettingsPage = lazy(() => import('./pages/GlobalSettingsPage.tsx'));
const UsersPage = lazy(() => import('./pages/UsersPage.tsx'));
const MeshCoreSourcePage = lazy(() => import('./pages/MeshCoreSourcePage.tsx'));
const MeshCoreIngestSourcePage = lazy(() => import('./pages/MeshCoreIngestSourcePage.tsx'));
const ReticulumSourcePage = lazy(() => import('./pages/ReticulumSourcePage.tsx'));
const LookupOnlyBridgeSourcePage = lazy(() => import('./pages/LookupOnlyBridgeSourcePage.tsx'));

// Publish the iOS keyboard overlay height as `--keyboard-inset` on
// `document.documentElement` for the lifetime of the page (issue #2994).
// Idempotent — safe to call from each route root if needed; we install
// here so the variable exists from first paint.
installKeyboardInsetsObserver();

/**
 * Wraps App with SourceProvider then WebSocketProvider so that useWebSocket()
 * can call useSource() and get the real sourceId for room subscription and
 * cache key targeting. WebSocketProvider must be INSIDE SourceProvider.
 *
 * Slice 4 of the MeshCore-as-source refactor: dispatch on `source.type`.
 * Meshcore sources render the dedicated MeshCoreSourcePage, which talks to
 * the `/api/sources/:id/meshcore/*` routes; Reticulum sources (#3960 Phase
 * 1b WP2) render ReticulumSourcePage the same way, talking to
 * `/api/sources/:id/reticulum/*`; everything else falls through to the
 * legacy Meshtastic <App>.
 *
 * Exported (not just module-local) so `SourceApp` can be exercised directly
 * in a dispatch test without importing this file's module-level
 * `ReactDOM.createRoot(...).render(...)` side effect for anything other
 * than mounting to the DOM.
 */
export function SourceApp() {
  // Local boundary so a source switch shows the placeholder in place of the
  // lazily loaded per-source page, without suspending the whole route tree.
  return (
    <Suspense fallback={<RouteLoading />}>
      <SourceAppDispatch />
    </Suspense>
  );
}

// The per-source pages. They stay declared here, in this order: the eager-CSS
// plugin (vite.config.ts) walks this file's lazy() imports to fix the cascade.
const SOURCE_PAGES: SourcePages = { App, MeshCoreSourcePage, MeshCoreIngestSourcePage, ReticulumSourcePage, LookupOnlyBridgeSourcePage };

function SourceAppDispatch() {
  const { sourceId, '*': splat } = useParams<{ sourceId: string; '*': string }>();
  // #6843: a lookup-only MQTT bridge is reachable here (its settings page),
  // though no view lists it; without this it fell through to the device shell.
  const { data: sources, isLoading } = useDashboardSources({ includeLookupOnly: true });

  if (!sourceId) return <Navigate to="/" replace />;

  const source = sources?.find((s) => s.id === sourceId);

  // While the source list is in flight we don't yet know whether to render
  // App or the meshcore/reticulum page. Block both so we don't flash the
  // wrong UI and immediately re-mount on switch — App is heavy and re-mount
  // is costly.
  if (isLoading && !source) {
    return <RouteLoading />;
  }

  // The type dispatch is shared with the Workspace (#6365): sourceDispatch.tsx.
  return renderSourceApp(SOURCE_PAGES, sourceId, source, splat);
}

const sharedProviders = (children: React.ReactNode) => (
  <CsrfProvider>
    <AuthProvider>
      <WebSocketProvider>
        {children}
      </WebSocketProvider>
    </AuthProvider>
  </CsrfProvider>
);

// Source routes need auth but NOT an outer WebSocket — SourceApp provides its own
// WebSocketProvider inside SourceProvider so useSource() is in scope.
const sourceRouteProviders = (children: React.ReactNode) => (
  <CsrfProvider>
    <AuthProvider>
      {children}
    </AuthProvider>
  </CsrfProvider>
);

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {/* Last resort: without a boundary here an uncaught render or unmount
        error empties #root and the user sees a blank page. */}
    <ErrorBoundary fallback={(error, retry) => <AppErrorScreen error={error} onRetry={retry} />}>
    <Suspense fallback={<RouteLoading />}>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter basename={appBasename}>
          {/* Classic or the Workspace, per user (#6365). The Classic route
              table below is unchanged. */}
          <LayoutGate classic={
          <Routes>
            {/* Standalone routes — no auth providers needed */}
            <Route path="packet-monitor" element={<PacketMonitorPage />} />

            {/* Operator-hosted privacy/terms/contact document (#5156).
                Deliberately outside every auth provider: a policy that only
                logged-in users can read defeats the purpose, and the tokenless
                embed bundle links here too. */}
            <Route path="privacy/:slug" element={<PrivacyDocumentPage />} />

            {/* Source-specific view — SourceProvider wraps WebSocketProvider for correct sourceId */}
            <Route
              path="source/:sourceId/*"
              element={sourceRouteProviders(<SourceApp />)}
            />

            {/* Unified cross-source views */}
            <Route
              path="unified/messages"
              element={sharedProviders(
                // SettingsProvider so the embedded <LinkPreview> can read the
                // global "show link previews" toggle (issue #3416).
                <SettingsProvider baseUrl={appBasename}>
                  <UnifiedMessagesPage />
                </SettingsProvider>
              )}
            />
            <Route
              path="unified/telemetry"
              element={sharedProviders(
                // SettingsProvider so the range buttons follow the telemetry
                // retention settings (#6829).
                <SettingsProvider baseUrl={appBasename}>
                  <UnifiedTelemetryPage />
                </SettingsProvider>
              )}
            />
            <Route
              path="unified/packets"
              element={sharedProviders(<UnifiedPacketMonitorPage />)}
            />

            {/* Analysis workspace */}
            <Route
              path="analysis"
              element={sharedProviders(<MapAnalysisPage />)}
            />

            {/* Reports workspace (cross-source analytical reports) */}
            <Route
              path="reports"
              element={sharedProviders(<ReportsPage />)}
            />

            {/* Automation Engine (global, #3653). SettingsProvider applies the
                user's theme to <html>; without it this page always rendered in
                the dark default (#4173 review M15). */}
            <Route
              path="automations"
              element={sharedProviders(
                <SettingsProvider>
                  <AutomationsPage />
                </SettingsProvider>
              )}
            />

            {/* Global settings */}
            <Route
              path="settings"
              element={sharedProviders(<GlobalSettingsPage />)}
            />

            {/* User management */}
            <Route
              path="users"
              element={sharedProviders(<UsersPage />)}
            />

            {/* Dashboard / landing page */}
            <Route
              path="*"
              element={sharedProviders(<DashboardPage />)}
            />
          </Routes>
          } />
        </BrowserRouter>
        <ReactQueryDevtools initialIsOpen={false} />
      </QueryClientProvider>
    </Suspense>
    </ErrorBoundary>
  </React.StrictMode>
);
