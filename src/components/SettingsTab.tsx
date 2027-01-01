import React, { useState, useEffect, useCallback, useReducer, useRef, useMemo, useContext } from 'react';
import { QueryClientContext } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { UiIcon } from './icons';
import { PasswordField } from './shared/config/PasswordField';
import '../styles/settings.css';
import { timeZoneOptions } from '../hooks/useNodeTimezone';
import { useSaveBar } from '../hooks/useSaveBar';
import { NumberInput } from './common/NumberInput';
import { NumberInputScope } from './common/NumberInputScope';
import { useNumberInputScope } from './common/numberInputScopeContext';
import { TemperatureUnit } from '../utils/temperature';
import { SortField, SortDirection } from '../types/ui';
import { version } from '../../package.json';
import apiService from '../services/api';
import { logger } from '../utils/logger';
import { useToast } from './ToastContainer';
import { useCsrfFetch } from '../hooks/useCsrfFetch';
import { getAllTilesets, type TilesetId } from '../config/tilesets';
import { type NodeListStyle } from '../utils/nodeColor';
import PacketMonitorSettings from './PacketMonitorSettings';
import AudioNotificationSettings from './AudioNotificationSettings';
import PkiDmGlobalToggle from './settings/PkiDmGlobalToggle';
import PrivacyDocumentsSection from './settings/PrivacyDocumentsSection';
import settingsStyles from './SettingsTab.module.css';
import SystemBackupSection from './configuration/SystemBackupSection';
import DatabaseMaintenanceSection from './configuration/DatabaseMaintenanceSection';
import ScriptsSection from './settings/ScriptsSection';
import CoverageMqttRecordingSection from './settings/CoverageMqttRecordingSection';
import MqttNativeSendSection from './settings/MqttNativeSendSection';
import AnonMqttConsentSection from './settings/AnonMqttConsentSection';
import { isMqttConsentFilterSourceType } from '../utils/mqttConsentFilter';
import FirmwareUpdateSection from './configuration/FirmwareUpdateSection';
import PkiDmDecryptionSection from './configuration/PkiDmDecryptionSection';
import ReliablePkiSection from './settings/ReliablePkiSection';
import NodeNameSanitizerSection from './settings/NodeNameSanitizerSection';
import MqttBridgeConfigurationView from './MQTT/MqttBridgeConfigurationView';
import ReticulumRetentionSection from './settings/ReticulumRetentionSection';
import DefaultMeshtasticSourceSection from './settings/DefaultMeshtasticSourceSection';
import AiSummarySection from './settings/AiSummarySection';
import { MovedSettingNote } from './common/MovedSettingNote';
import SystemRestartSection from './settings/SystemRestartSection';
import SignFlipCorrectionSettings from './settings/SignFlipCorrectionSettings';
import NodeDimmingSettings from './settings/NodeDimmingSettings';
import HideIncompleteNodesSetting from './settings/HideIncompleteNodesSetting';
import TelemetryRetentionSettings from './settings/TelemetryRetentionSettings';
import TelemetryDataActions from './settings/TelemetryDataActions';
import { parseSignFlipSettings, clampSignFlipRangeKm, SIGN_FLIP_DEFAULT_RANGE_KM } from '../utils/signFlipPosition';
import ChannelDatabaseSection from './configuration/ChannelDatabaseSection';
import { CustomThemeManagement } from './CustomThemeManagement';
import { CustomTilesetManager } from './CustomTilesetManager';
import { TranslationConfigSection } from './configuration/TranslationConfigSection';
import { type TranslationProvider } from '../types/translation';
import {
  DEFAULT_TRANSLATION_PROVIDER,
  TRANSLATION_PROVIDER_SETTING_KEYS,
  emptyTranslationProviderFieldValues,
  isTranslationProvider,
  type TranslationProviderFieldValues,
} from '../types/translationProviders';
import { getEffectiveTileset, type Theme, type AppearanceMode, type NodeHopsCalculation, useSettings } from '../contexts/SettingsContext';
import { type SortOption as DashboardSortOption } from './Dashboard/types';
import { LanguageSelector } from './LanguageSelector';
import SectionNav from './SectionNav';
import sectionNavLayout from './SectionNav.module.css';
import { GlobalSettingsLink } from './nav/GlobalSettingsLink';
import { GLOBAL_SETTINGS_PATH } from './nav/sourceNavEntries';
import {
  GLOBAL_SETTINGS_SECTIONS,
  SOURCE_SETTINGS_SECTIONS,
  settingsNavItems,
  hasDeviceConfigurationPage,
} from './search/configSections';
import PositionEstimationSection from './PositionEstimationSection';
import AutoEnrichmentSection from './AutoEnrichmentSection';
import MeshWarsSection from './MeshWarsSection';
import MeshIssuesSection from './MeshIssuesSection';
import TapbackEmojiSettings from './TapbackEmojiSettings';
import EmbedSettings from './settings/EmbedSettings';
import { DefaultMapCenterPicker } from './configuration/DefaultMapCenterPicker';
import { useAuth } from '../contexts/AuthContext';
import GeoJsonLayerManager from './GeoJsonLayerManager';
import MapStyleManager from './MapStyleManager';
import { useDashboardSources } from '../hooks/useDashboardData';
import { DEFAULT_TERRARIUM_URL } from '../types/elevation';
import { ADSB_FEEDS, ADSB_FEED_IDS, DEFAULT_ADSB_FEED, isAdsbFeed } from '../utils/adsbFeeds';
import { clampCoverageRetentionDays, COVERAGE_RETENTION_DEFAULT_DAYS, isCoverageMqttSourceType } from '../utils/coverage';
import { clampTelemetryRetentionDays, TELEMETRY_RETENTION_DAYS_DEFAULT, TELEMETRY_RETENTION_DAYS_MAX, TELEMETRY_RETENTION_DAYS_MIN } from '../utils/telemetryRangePresets';
import { clampDirectRfRetentionDays, DIRECT_RF_RETENTION_DEFAULT_DAYS, DIRECT_RF_RETENTION_MAX_DAYS, DIRECT_RF_RETENTION_MIN_DAYS } from '../utils/directRfContacts';
import { useSourceQuery } from '../hooks/useSourceQuery';
import { useSource } from '../contexts/SourceContext';
import {
  SETTINGS_TAB_PER_SOURCE_KEYS,
  NODE_DISPLAY_NUMERIC_DEFAULTS,
  NODE_DISPLAY_STRING_DEFAULTS,
  parseNodeDetailsMaxAgeHours,
  parseNodeDisplayNumber,
  parseNodeDisplayBoolean,
  parseTxTargetMaxAgeHoursWhenUnlimited,
  NODE_DETAILS_MAX_AGE_HOURS_RANGE,
  TX_TARGET_MAX_AGE_HOURS_WHEN_UNLIMITED_DEFAULT,
  TX_TARGET_MAX_AGE_HOURS_WHEN_UNLIMITED_RANGE,
} from '../constants/nodeDisplayDefaults';
import {
  parseAircraftSettings,
  AIRCRAFT_AGL_RANGE,
  AIRCRAFT_MSL_RANGE,
  DEFAULT_AIRCRAFT_AGL_THRESHOLD_M,
  DEFAULT_AIRCRAFT_MSL_THRESHOLD_M,
  parseAircraftAgeOutSettings,
  parseAircraftAgeOutLastResult,
  isAircraftAgeOutAction,
  AIRCRAFT_AGE_OUT_HOURS_DEFAULT,
  AIRCRAFT_AGE_OUT_HOURS_RANGE,
  DEFAULT_AIRCRAFT_AGE_OUT_ACTION,
  type AircraftAgeOutAction,
  type AircraftAgeOutLastResult,
} from '../utils/aircraftClassification';
import { formatDateTime } from '../utils/datetime';
import {
  SOLAR_GRID_SIZES,
  SOLAR_REFRESH_HOURS,
  DEFAULT_SOLAR_GRID_SIZE,
  DEFAULT_SOLAR_REFRESH_HOURS,
  pickSolarOption,
} from '../utils/solarGrid';
import SolarMonitoringSettings from './SolarMonitoringSettings';

type DistanceUnit = 'km' | 'mi';
type PositionHistoryLineStyle = 'linear' | 'spline';
type TimeFormat = '12' | '24';
type DateFormat = 'MM/DD/YYYY' | 'DD/MM/YYYY' | 'YYYY-MM-DD';
type MapPinStyle = 'meshmonitor' | 'official';
type MapPinColorMode = 'node' | 'hops';
type IconStyle = 'lucide' | 'emoji';

// --- Task 5.3 (#3962 Phase 5) draft-object rewrite ---------------------------------------------
// SettingsTab used to mirror every editable field into its own `local*` useState (49 of them),
// re-seeded/diffed/reset/saved via four hand-maintained dependency arrays enumerating every field
// (~35/~57/~35/~95 deps respectively). This collapses all 49 mirrors into one SettingsDraft
// reducer: `updateField` replaces every `setLocalXxx`, `baseline` (a memoized snapshot of the
// current context/props/initial* values) replaces the props-effect body, `hasChanges` is now
// `!settingsDraftEqual(draft, baseline)` instead of 57 hand-written `!==` comparisons, and
// `resetChanges`/`handleSave` operate on the whole draft generically instead of listing every
// field. See docs/internal/dev-notes/REMEDIATION_PLAN.md §5.3 and CLAUDE.md "Adding New Settings".
//
// Three save channels are preserved (see CLAUDE.md): (A) prop-callback-backed fields fan out via
// the `onXxxChange` props passed down from App.tsx; (B) context-setter-backed fields fan out via
// the (5.1/5.2-stabilized, useCallback-wrapped) SettingsContext/UIContext setters; (C) server-only
// fields have no prop/context home and are dirty-tracked against an `initial*` snapshot captured
// from the settings-fetch effect. `buildBaseline`/`applyDraft` below read/write all three uniformly.
interface SettingsDraft {
  // Category A + B fields, named as their POST-body key (see handleSave's explicit `settings = {}`
  // literal — server.settings-persistence.test.ts regex-parses that literal, so its keys must stay
  // literal source text, not a spread/computed payload).
  maxNodeAgeHours: number;
  nodeDetailsMaxAgeHours: number;
  inactiveNodeThresholdHours: number;
  inactiveNodeCheckIntervalMinutes: number;
  inactiveNodeCooldownHours: number;
  temperatureUnit: TemperatureUnit;
  distanceUnit: DistanceUnit;
  positionHistoryLineStyle: PositionHistoryLineStyle;
  telemetryVisualizationHours: number;
  favoriteTelemetryStorageDays: number;
  preferredSortField: SortField;
  preferredSortDirection: SortDirection;
  timeFormat: TimeFormat;
  dateFormat: DateFormat;
  mapTilesetLight: TilesetId;
  mapTilesetDark: TilesetId;
  mapPinStyle: MapPinStyle;
  mapPinColorMode: MapPinColorMode;
  nodeListStyle: NodeListStyle;
  iconStyle: IconStyle;
  neighborInfoMinZoom: number;
  defaultMapCenterLat: number | null;
  defaultMapCenterLon: number | null;
  defaultMapCenterZoom: number | null;
  mapCenterTargetZoom: number;
  mapZoomGateThreshold: number;
  mapClusteringEnabled: boolean;
  defaultLandingPage: string;
  appearanceMode: AppearanceMode;
  darkTheme: Theme;
  lightTheme: Theme;
  nodeHopsCalculation: NodeHopsCalculation;
  preferredDashboardSortOption: DashboardSortOption;
  linkPreviewsEnabled: boolean;
  discardInvalidPositions: boolean;
  noIndexEnabled: boolean;
  meshcoreChannelRetryEnabled: boolean;
  hideIncompleteNodes: boolean;
  // Dimming trio (#4412 Phase 3 WP4) — moved onto the draft from their own
  // ad-hoc initialNodeDimmingSettings dirty-tracker; see nodeDimmingChanged's
  // deletion below.
  nodeDimmingEnabled: boolean;
  nodeDimmingStartHours: number;
  nodeDimmingMinOpacity: number;
  // Likely-aircraft detection (#5364/#5365 Phase 1 WP5) — unseeded Node
  // Display keys (AIRCRAFT_NODE_DISPLAY_KEYS), same scoped-POST routing as
  // the group above via NODE_DISPLAY_SETTING_KEYS.
  aircraftDetectionEnabled: boolean;
  aircraftAglThresholdMeters: number;
  aircraftMslThresholdMeters: number;
  // Aircraft age-out (#5364/#5365 Phase 2) — same per-source routing.
  aircraftAgeOutEnabled: boolean;
  /** #5704: ask a newly flagged aircraft for its position (opt-in, transmits). */
  aircraftPositionRequestsEnabled: boolean;
  aircraftAgeOutHours: number;
  aircraftAgeOutAction: AircraftAgeOutAction;
  // Sign-flipped position correction (#5363) — per-source Node Display keys
  // (SIGN_FLIP_NODE_DISPLAY_KEYS). Range in km; reference as typed strings
  // (blank = use the source's own node).
  signFlipCorrectionEnabled: boolean;
  signFlipCorrectionRangeKm: number;
  signFlipReferenceLatitude: string;
  signFlipReferenceLongitude: string;
  solarMonitoringEnabled: boolean;
  // Category C: server-only settings, no prop/context home — dirty-tracked against an `initial*`
  // snapshot (see buildBaseline) rather than a prop/context value.
  packetLogEnabled: boolean;
  packetLogMaxCount: number;
  packetLogMaxAgeHours: number;
  homoglyphEnabled: boolean;
  localStatsIntervalMinutes: number;
  // TX-target window when maxNodeAgeHours is 0 ("unlimited", #5376). Per-source,
  // server-only — same Category C pattern as localStatsIntervalMinutes.
  txTargetMaxAgeHoursWhenUnlimited: number;
  meshcoreCliTimeoutSeconds: number;
  // #5909: global opt-in, default off. Server-only (Category C): read by the
  // hop-candidates route, never via SettingsContext.
  meshcoreCrossSourceHopResolution: boolean;
  adminRetryAttempts: number;
  // Coverage Report retention window, in days (#5277 P1 WP2). Global, no
  // SettingsContext prop home — same Category C pattern as the two above.
  coverageRetentionDays: number;
  // Non-favorite telemetry retention, in days (#6829). Global; mirrored into
  // SettingsContext after a save so the graph range buttons follow it.
  telemetryRetentionDays: number;
  // Direct RF Contacts retention window, in days (#6210). Global, same
  // Category C pattern as coverageRetentionDays.
  directRfRetentionDays: number;
  analyticsProvider: string;
  analyticsConfig: Record<string, string>;
  appriseApiServerUrl: string;
  // Privacy disclosure links (#5156). Empty string = no link rendered. A
  // hosted document for the same slug overrides the URL at read time.
  privacyPolicyUrl: string;
  termsOfServiceUrl: string;
  contactUrl: string;
  externalUrl: string;
  elevationEnabled: boolean;
  elevationSourceUrl: string;
  // ADS-B flight matching (#5374). Global outbound service, same admin-field
  // pattern as the elevation pair. `adsbApiToken` maps to the server-only
  // `adsb_api_token` key (admins receive it unmasked).
  // Tropospheric ducting overlay (#5734). Global, admin-only, off by default.
  ductingOverlayEnabled: boolean;
  mqttRootDirectoryRefreshEnabled: boolean;
  adsbMatchEnabled: boolean;
  adsbFeed: string;
  adsbApiToken: string;
  // Open-Meteo solar options (#6523). Global, admin-only, server-backed with
  // no SettingsContext home; `solarOpenMeteoApiToken` maps to the server-only
  // `solar_open_meteo_api_token` key (admins receive it unmasked).
  solarOpenMeteoApiToken: string;
  solarGridSize: string;
  solarRefreshHours: string;
  // OpenSky Network credentials (#5877): server-only `adsb_opensky_client_*`.
  adsbOpenSkyClientId: string;
  adsbOpenSkyClientSecret: string;
  // Deployment-wide Carto basemap API key (#4934). Global, admin-set, publicly
  // readable (NOT a secret) — publishable, domain-restricted token appended to
  // Carto tile URLs. Mirrors the elevationSourceUrl admin-field pattern.
  cartoApiKey: string;
  // ATAK/CoT Phase 3 (issue #3691): global singleton plaintext TCP CoT feed
  // server, not per-source — mirrors the elevation fields above.
  cotFeedEnabled: boolean;
  cotFeedPort: number;
  // Public-instance mode (#5156). Global; master default OFF, sub-toggles default ON.
  publicInstanceModeEnabled: boolean;
  publicInstanceHideLongNames: boolean;
  publicInstanceHidePublicKeys: boolean;
  publicInstanceRoundTimestamps: boolean;
  publicInstanceHideMessageText: boolean;
  // Anonymous sending (#6499). Global, default OFF.
  allowAnonymousSend: boolean;
  // Virtual Node message replay (#6160). Global, opt-in (default off). Same
  // Category C pattern as the fields above — no SettingsContext home; read
  // server-side by VirtualNodeServer. Exclude list is a CSV of IPs.
  virtualNodeReplayEnabled: boolean;
  virtualNodeReplayExcludeIps: string;
  // Translation settings (global)
  translationEnabled: boolean;
  translationProvider: TranslationProvider;
  // Provider fields (#5518): one draft field per settings key in the provider
  // descriptors (src/types/translationProviders.ts). Hand-written on purpose;
  // `updateField(key, …)` in the section mount below fails to compile if a
  // descriptor key is missing here.
  translationUrl: string;
  translationLibreTranslateApiKey: string;
  translationOpenAiBaseUrl: string;
  translationModel: string;
  translationOpenAiApiKey: string;
  translationDeeplApiKey: string;
  translationDeeplUrl: string;
  translationGoogleApiKey: string;
  translationDefaultLanguage: string;
  translationDefaultOutgoingLanguage: string;
  /** IANA zone for cron schedules and {DATE}/{TIME} (#7019). Blank = server zone. */
  scheduleTimezone: string;
}

type SettingsDraftAction =
  | { type: 'field'; patch: Partial<SettingsDraft> }
  | { type: 'reseed'; next: SettingsDraft };

function settingsDraftReducer(state: SettingsDraft, action: SettingsDraftAction): SettingsDraft {
  switch (action.type) {
    case 'field':
      return { ...state, ...action.patch };
    case 'reseed':
      return action.next;
    default:
      return state;
  }
}

// Shallow-equal over the flat draft. Every field but `analyticsConfig` is a primitive (or null),
// compared by `===`; the one nested-object field is compared by JSON content so re-typing a value
// back to its original text doesn't spuriously report a change (matches the old
// `JSON.stringify(localAnalyticsConfig) !== initialAnalyticsConfig` comparison it replaces).
function settingsDraftEqual(a: SettingsDraft, b: SettingsDraft): boolean {
  const keys = Object.keys(a) as (keyof SettingsDraft)[];
  return keys.every((key) => {
    const av = a[key];
    const bv = b[key];
    if (av !== null && bv !== null && typeof av === 'object' && typeof bv === 'object') {
      return JSON.stringify(av) === JSON.stringify(bv);
    }
    return av === bv;
  });
}

// Pure function of (mode, dark, light) — replaces the old `getLocalEffectiveTheme` useCallback,
// which had no callers besides handleSave and doesn't need its own memoized identity.
function computeEffectiveTheme(mode: AppearanceMode, dark: Theme, light: Theme): Theme {
  if (mode === 'dark') return dark;
  if (mode === 'light') return light;
  const systemIsDark = typeof window !== 'undefined' && window.matchMedia
    ? window.matchMedia('(prefers-color-scheme: dark)').matches
    : true;
  return systemIsDark ? dark : light;
}

interface SettingsTabProps {
  maxNodeAgeHours: number;
  inactiveNodeThresholdHours: number;
  inactiveNodeCheckIntervalMinutes: number;
  inactiveNodeCooldownHours: number;
  temperatureUnit: TemperatureUnit;
  distanceUnit: DistanceUnit;
  positionHistoryLineStyle: PositionHistoryLineStyle;
  telemetryVisualizationHours: number;
  favoriteTelemetryStorageDays: number;
  preferredSortField: SortField;
  preferredSortDirection: SortDirection;
  timeFormat: TimeFormat;
  dateFormat: DateFormat;
  mapTilesetLight: TilesetId;
  mapTilesetDark: TilesetId;
  mapPinStyle: MapPinStyle;
  mapPinColorMode: MapPinColorMode;
  nodeListStyle: NodeListStyle;
  iconStyle: IconStyle;
  theme: Theme;
  language: string;
  solarMonitoringEnabled: boolean;
  baseUrl: string;
  onMaxNodeAgeChange: (hours: number) => void;
  onInactiveNodeThresholdHoursChange: (hours: number) => void;
  onInactiveNodeCheckIntervalMinutesChange: (minutes: number) => void;
  onInactiveNodeCooldownHoursChange: (hours: number) => void;
  onTemperatureUnitChange: (unit: TemperatureUnit) => void;
  onDistanceUnitChange: (unit: DistanceUnit) => void;
  onPositionHistoryLineStyleChange: (style: PositionHistoryLineStyle) => void;
  onTelemetryVisualizationChange: (hours: number) => void;
  onFavoriteTelemetryStorageDaysChange: (days: number) => void;
  onPreferredSortFieldChange: (field: SortField) => void;
  onPreferredSortDirectionChange: (direction: SortDirection) => void;
  onTimeFormatChange: (format: TimeFormat) => void;
  onDateFormatChange: (format: DateFormat) => void;
  onMapTilesetsChange: (light: TilesetId, dark: TilesetId) => void;
  onMapPinStyleChange: (style: MapPinStyle) => void;
  onMapPinColorModeChange: (mode: MapPinColorMode) => void;
  onNodeListStyleChange: (style: NodeListStyle) => void;
  onIconStyleChange: (style: IconStyle) => void;
  onLanguageChange: (language: string) => void;
  onSolarMonitoringEnabledChange: (enabled: boolean) => void;
  mode?: 'global' | 'source';
}


const SettingsTab: React.FC<SettingsTabProps> = ({
  maxNodeAgeHours,
  inactiveNodeThresholdHours,
  inactiveNodeCheckIntervalMinutes,
  inactiveNodeCooldownHours,
  temperatureUnit,
  distanceUnit,
  positionHistoryLineStyle,
  telemetryVisualizationHours,
  favoriteTelemetryStorageDays,
  preferredSortField,
  preferredSortDirection,
  timeFormat,
  dateFormat,
  mapTilesetLight,
  mapTilesetDark,
  mapPinStyle,
  mapPinColorMode,
  nodeListStyle,
  iconStyle,
  language,
  solarMonitoringEnabled,
  baseUrl,
  onMaxNodeAgeChange,
  onInactiveNodeThresholdHoursChange,
  onInactiveNodeCheckIntervalMinutesChange,
  onInactiveNodeCooldownHoursChange,
  onTemperatureUnitChange,
  onDistanceUnitChange,
  onPositionHistoryLineStyleChange,
  onTelemetryVisualizationChange,
  onFavoriteTelemetryStorageDaysChange,
  onPreferredSortFieldChange,
  onPreferredSortDirectionChange,
  onTimeFormatChange,
  onDateFormatChange,
  onMapTilesetsChange,
  onMapPinStyleChange,
  onMapPinColorModeChange,
  onNodeListStyleChange,
  onIconStyleChange,
  onLanguageChange,
  onSolarMonitoringEnabledChange,
  mode
}) => {
  const show = (sectionId: string) =>
    !mode || (mode === 'global'
      ? GLOBAL_SETTINGS_SECTIONS.has(sectionId)
      : SOURCE_SETTINGS_SECTIONS.has(sectionId));

  const { t } = useTranslation();
  const csrfFetch = useCsrfFetch();
  const { authStatus, hasPermission } = useAuth();
  const isAdmin = authStatus?.user?.isAdmin ?? false;
  // Position Estimation maps to the global `settings` resource on the backend
  // (status → settings:read, save/run-now → settings:write), so gate its UI on
  // the same permission rather than the per-source `automation` resource it
  // used to live under. isAdmin short-circuits inside hasPermission.
  // 'settings' is sourcey (Phase 6 #4416). This tab hosts both global and
  // per-source panels behind one gate; per-panel scoping is out of scope for
  // this phase (see PER_SOURCE_NODE_DISPLAY_PHASE6_SPEC.md §5.3) — anySource
  // mirrors the union check the mostly-unscoped settings routes use.
  const canWriteSettings = hasPermission('settings', 'write', { anySource: true });
  // Sections that came here from other pages keep the grant their own routes
  // check (#5683 follow-up): the bridge setup reads `sources`, PKI DM
  // decryption reads and writes this source's `configuration`. Holding
  // `settings:read` opens this page; it does not open those.
  const canReadSources = hasPermission('sources', 'read');
  const canReadConfiguration = hasPermission('configuration', 'read');
  const canWriteConfiguration = hasPermission('configuration', 'write');
  const {
    customThemes,
    customTilesets,
    enableAudioNotifications,
    setEnableAudioNotifications,
    linkPreviewsEnabled,
    setLinkPreviewsEnabled,
    discardInvalidPositions,
    setDiscardInvalidPositions,
    noIndexEnabled,
    setNoIndexEnabled,
    meshcoreChannelRetryEnabled,
    setMeshcoreChannelRetryEnabled,
    nodeDimmingEnabled,
    setNodeDimmingEnabled,
    nodeDimmingStartHours,
    setNodeDimmingStartHours,
    nodeDimmingMinOpacity,
    setNodeDimmingMinOpacity,
    nodeHopsCalculation,
    setNodeHopsCalculation,
    preferredDashboardSortOption,
    setPreferredDashboardSortOption,
    neighborInfoMinZoom,
    setNeighborInfoMinZoom,
    defaultMapCenterLat,
    defaultMapCenterLon,
    defaultMapCenterZoom,
    setDefaultMapCenterLat,
    setDefaultMapCenterLon,
    setDefaultMapCenterZoom,
    mapCenterTargetZoom,
    mapZoomGateThreshold,
    mapClusteringEnabled,
    setMapCenterTargetZoom,
    setMapZoomGateThreshold,
    setMapClusteringEnabled,
    defaultLandingPage,
    setDefaultLandingPage,
    appearanceMode,
    setAppearanceMode,
    darkTheme,
    setDarkTheme,
    lightTheme,
    setLightTheme,
  } = useSettings();
  const { data: availableSources = [] } = useDashboardSources();
  const queryClient = useContext(QueryClientContext);
  // #4412 Phase 3: showIncompleteNodes moved from UIContext to SettingsContext
  // (per-source, like the rest of the Node Display group).
  const { showIncompleteNodes, setHideIncompleteNodes, nodeDetailsMaxAgeHours, setNodeDetailsMaxAgeHours } = useSettings();
  const { setTelemetryRetentionDays } = useSettings();
  // #4412 Phase 3 WP4: scopes the Node Display GET/POST to the active source.
  // '' in mode="global" (GlobalSettingsPage renders outside a SourceProvider).
  const sourceQuery = useSourceQuery();
  // Scope destructive purges to the source whose Danger Zone this is; null in
  // global mode. `useSourceQuery()` returns a query string, so read the id
  // directly rather than parsing it back out (#5088).
  // sourceType (#5277 P2 WP3, widened P3 WP4) gates the Coverage recording
  // section/nav item to MQTT-shaped sources — see isCoverageMqttSourceType
  // below.
  const { sourceId: purgeSourceId, sourceType } = useSource();

  // Single draft reducer replacing the 49 `local*` mirrors (Task 5.3). Lazy-initialized once from
  // the current context/props values; category-C fields (no context/prop home) start at their
  // pre-fetch defaults and are corrected by the reseed effect once fetchServerSettings resolves.
  const [draft, dispatch] = useReducer(settingsDraftReducer, undefined, (): SettingsDraft => ({
    maxNodeAgeHours,
    nodeDetailsMaxAgeHours,
    inactiveNodeThresholdHours,
    inactiveNodeCheckIntervalMinutes,
    inactiveNodeCooldownHours,
    temperatureUnit,
    distanceUnit,
    positionHistoryLineStyle,
    telemetryVisualizationHours,
    favoriteTelemetryStorageDays,
    preferredSortField,
    preferredSortDirection,
    timeFormat,
    dateFormat,
    mapTilesetLight,
    mapTilesetDark,
    mapPinStyle,
  mapPinColorMode,
    nodeListStyle,
    iconStyle,
    neighborInfoMinZoom,
    defaultMapCenterLat,
    defaultMapCenterLon,
    defaultMapCenterZoom,
    mapCenterTargetZoom,
    mapZoomGateThreshold,
    mapClusteringEnabled,
    defaultLandingPage,
    appearanceMode,
    darkTheme,
    lightTheme,
    nodeHopsCalculation,
    preferredDashboardSortOption,
    linkPreviewsEnabled,
    discardInvalidPositions,
    noIndexEnabled,
    meshcoreChannelRetryEnabled,
    hideIncompleteNodes: !showIncompleteNodes,
    nodeDimmingEnabled,
    nodeDimmingStartHours,
    nodeDimmingMinOpacity,
    aircraftDetectionEnabled: true,
    aircraftAglThresholdMeters: DEFAULT_AIRCRAFT_AGL_THRESHOLD_M,
    aircraftMslThresholdMeters: DEFAULT_AIRCRAFT_MSL_THRESHOLD_M,
    aircraftAgeOutEnabled: false,
    aircraftPositionRequestsEnabled: false,
    aircraftAgeOutHours: AIRCRAFT_AGE_OUT_HOURS_DEFAULT,
    aircraftAgeOutAction: DEFAULT_AIRCRAFT_AGE_OUT_ACTION,
    signFlipCorrectionEnabled: false,
    signFlipCorrectionRangeKm: SIGN_FLIP_DEFAULT_RANGE_KM,
    signFlipReferenceLatitude: '',
    signFlipReferenceLongitude: '',
    solarMonitoringEnabled,
    packetLogEnabled: false,
    packetLogMaxCount: 1000,
    packetLogMaxAgeHours: 24,
    homoglyphEnabled: false,
    localStatsIntervalMinutes: NODE_DISPLAY_NUMERIC_DEFAULTS.localStatsIntervalMinutes,
    txTargetMaxAgeHoursWhenUnlimited: TX_TARGET_MAX_AGE_HOURS_WHEN_UNLIMITED_DEFAULT,
    meshcoreCliTimeoutSeconds: 15,
    meshcoreCrossSourceHopResolution: false,
    adminRetryAttempts: 1,
    coverageRetentionDays: COVERAGE_RETENTION_DEFAULT_DAYS,
    telemetryRetentionDays: TELEMETRY_RETENTION_DAYS_DEFAULT,
    directRfRetentionDays: DIRECT_RF_RETENTION_DEFAULT_DAYS,
    analyticsProvider: 'none',
    analyticsConfig: {},
    appriseApiServerUrl: '',
    privacyPolicyUrl: '',
    termsOfServiceUrl: '',
    contactUrl: '',
    externalUrl: '',
    elevationEnabled: false,
    elevationSourceUrl: '',
    ductingOverlayEnabled: false,
    mqttRootDirectoryRefreshEnabled: false,
    adsbMatchEnabled: false,
    adsbFeed: DEFAULT_ADSB_FEED,
    adsbApiToken: '',
    solarOpenMeteoApiToken: '',
    solarGridSize: String(DEFAULT_SOLAR_GRID_SIZE),
    solarRefreshHours: String(DEFAULT_SOLAR_REFRESH_HOURS),
    adsbOpenSkyClientId: '',
    adsbOpenSkyClientSecret: '',
    cartoApiKey: '',
    cotFeedEnabled: false,
    cotFeedPort: 8088,
    publicInstanceModeEnabled: false,
    publicInstanceHideLongNames: true,
    publicInstanceHidePublicKeys: true,
    publicInstanceRoundTimestamps: true,
    publicInstanceHideMessageText: true,
    allowAnonymousSend: false,
    virtualNodeReplayEnabled: false,
    virtualNodeReplayExcludeIps: '',
    translationEnabled: false,
    translationProvider: DEFAULT_TRANSLATION_PROVIDER,
    ...emptyTranslationProviderFieldValues(),
    translationDefaultLanguage: 'en',
    translationDefaultOutgoingLanguage: 'ja',
    scheduleTimezone: '',
  }));

  // Single stable field updater — every JSX onChange calls this instead of a per-field
  // `setLocalXxx`. Referentially stable ([] deps), so it never appears in a dependency array.
  const updateField = useCallback(<K extends keyof SettingsDraft>(key: K, value: SettingsDraft[K]) => {
    dispatch({ type: 'field', patch: { [key]: value } as Partial<SettingsDraft> });
  }, []);

  // initial* snapshots: category-C "pristine baseline" for server-only settings with no
  // prop/context home (dirty-tracked against these instead of a prop/context value — see
  // buildBaseline/baseline below). Populated by the server-fetch effect.
  const [initialPacketMonitorSettings, setInitialPacketMonitorSettings] = useState({ enabled: false, maxCount: 1000, maxAgeHours: 24 });
  const [initialHomoglyphEnabled, setInitialHomoglyphEnabled] = useState(false);
  const [initialLocalStatsIntervalMinutes, setInitialLocalStatsIntervalMinutes] = useState<number>(NODE_DISPLAY_NUMERIC_DEFAULTS.localStatsIntervalMinutes);
  const [initialTxTargetMaxAgeHoursWhenUnlimited, setInitialTxTargetMaxAgeHoursWhenUnlimited] = useState<number>(TX_TARGET_MAX_AGE_HOURS_WHEN_UNLIMITED_DEFAULT);
  // MeshCore CLI console reply-timeout (seconds), issue #4027. Local-only server-backed setting
  // (no SettingsContext prop), mirroring localStats above.
  const [initialMeshcoreCliTimeoutSeconds, setInitialMeshcoreCliTimeoutSeconds] = useState(15);
  const [initialMeshcoreCrossSourceHopResolution, setInitialMeshcoreCrossSourceHopResolution] = useState(false);
  const [initialAdminRetryAttempts, setInitialAdminRetryAttempts] = useState(1);
  // Coverage Report retention window (#5277 P1 WP2). Same Category C pattern.
  const [initialCoverageRetentionDays, setInitialCoverageRetentionDays] = useState(COVERAGE_RETENTION_DEFAULT_DAYS);
  // Non-favorite telemetry retention (#6829). Same Category C pattern.
  const [initialTelemetryRetentionDays, setInitialTelemetryRetentionDays] = useState(TELEMETRY_RETENTION_DAYS_DEFAULT);
  // Direct RF Contacts retention window (#6210). Same Category C pattern.
  const [initialDirectRfRetentionDays, setInitialDirectRfRetentionDays] = useState(DIRECT_RF_RETENTION_DEFAULT_DAYS);
  const [initialAnalyticsProvider, setInitialAnalyticsProvider] = useState<string>('none');
  const [initialAnalyticsConfig, setInitialAnalyticsConfig] = useState<string>('{}');
  const [initialAppriseApiServerUrl, setInitialAppriseApiServerUrl] = useState<string>('');
  const [initialPrivacyPolicyUrl, setInitialPrivacyPolicyUrl] = useState<string>('');
  const [initialTermsOfServiceUrl, setInitialTermsOfServiceUrl] = useState<string>('');
  const [initialContactUrl, setInitialContactUrl] = useState<string>('');
  // External URL (#4437). Same pattern as Apprise API Server above: global,
  // admin-only, server-backed, no SettingsContext prop home.
  const [initialExternalUrl, setInitialExternalUrl] = useState<string>('');
  // Elevation / Terrain source settings (#4111 Phase 3 WP-3). Mirrors the Apprise API Server
  // pattern above: initial snapshot for dirty-tracking, admins receive the unmasked
  // `elevationSourceUrl` (stripSecretSettings returns the full map to admins).
  const [initialElevationEnabled, setInitialElevationEnabled] = useState(false);
  const [initialElevationSourceUrl, setInitialElevationSourceUrl] = useState('');
  // Ducting overlay (#5734): same Category C pattern as elevation.
  const [initialDuctingOverlayEnabled, setInitialDuctingOverlayEnabled] = useState(false);
  const [initialMqttRootDirectoryRefreshEnabled, setInitialMqttRootDirectoryRefreshEnabled] = useState(false);
  // ADS-B flight matching (#5374): same Category C pattern as elevation.
  const [initialAdsbMatchEnabled, setInitialAdsbMatchEnabled] = useState(false);
  const [initialAdsbFeed, setInitialAdsbFeed] = useState<string>(DEFAULT_ADSB_FEED);
  const [initialAdsbApiToken, setInitialAdsbApiToken] = useState('');
  // Open-Meteo solar options (#6523): same Category C pattern as ADS-B.
  const [initialSolarOpenMeteoApiToken, setInitialSolarOpenMeteoApiToken] = useState('');
  const [initialSolarGridSize, setInitialSolarGridSize] = useState(String(DEFAULT_SOLAR_GRID_SIZE));
  const [initialSolarRefreshHours, setInitialSolarRefreshHours] = useState(String(DEFAULT_SOLAR_REFRESH_HOURS));
  const [initialAdsbOpenSkyClientId, setInitialAdsbOpenSkyClientId] = useState('');
  const [initialAdsbOpenSkyClientSecret, setInitialAdsbOpenSkyClientSecret] = useState('');
  // Likely-aircraft detection (#5364/#5365 Phase 1 WP5). Per-source, unseeded
  // Node Display keys (AIRCRAFT_NODE_DISPLAY_KEYS) — same Category C pattern
  // as the elevation pair above: no SettingsContext prop home, dirty-tracked
  // against an `initial*` snapshot populated by the server-fetch effect.
  const [initialAircraftDetectionEnabled, setInitialAircraftDetectionEnabled] = useState(true);
  const [initialAircraftAglThresholdMeters, setInitialAircraftAglThresholdMeters] = useState(DEFAULT_AIRCRAFT_AGL_THRESHOLD_M);
  const [initialAircraftMslThresholdMeters, setInitialAircraftMslThresholdMeters] = useState(DEFAULT_AIRCRAFT_MSL_THRESHOLD_M);
  // Aircraft age-out (#5364/#5365 Phase 2): same Category C pattern. The
  // last-run pair is server-written and read-only here (not in the draft).
  const [initialAircraftAgeOutEnabled, setInitialAircraftAgeOutEnabled] = useState(false);
  const [initialAircraftPositionRequestsEnabled, setInitialAircraftPositionRequestsEnabled] = useState(false);
  const [initialAircraftAgeOutHours, setInitialAircraftAgeOutHours] = useState(AIRCRAFT_AGE_OUT_HOURS_DEFAULT);
  const [initialAircraftAgeOutAction, setInitialAircraftAgeOutAction] = useState<AircraftAgeOutAction>(DEFAULT_AIRCRAFT_AGE_OUT_ACTION);
  // Sign-flip correction (#5363): Category C, one snapshot for the four keys.
  const [initialSignFlip, setInitialSignFlip] = useState({
    enabled: false,
    rangeKm: SIGN_FLIP_DEFAULT_RANGE_KM,
    referenceLatitude: '',
    referenceLongitude: '',
  });
  const [aircraftAgeOutLastRun, setAircraftAgeOutLastRun] = useState<{
    at: number | null;
    result: AircraftAgeOutLastResult | null;
  }>({ at: null, result: null });
  // #4934: deployment-wide Carto API key (no context/prop home, same admin-field
  // pattern as elevationSourceUrl above). Default '' (unset).
  const [initialCartoApiKey, setInitialCartoApiKey] = useState('');
  // ATAK/CoT feed server (#3691 Phase 3 WP2). Same pattern as elevation above:
  // global singleton, no context/prop home, default OFF / port 8088.
  const [initialCotFeedEnabled, setInitialCotFeedEnabled] = useState(false);
  const [initialCotFeedPort, setInitialCotFeedPort] = useState(8088);
  // Public-instance mode (#5156): master default OFF, sub-toggles default ON.
  const [initialPublicInstanceModeEnabled, setInitialPublicInstanceModeEnabled] = useState(false);
  const [initialPublicInstanceHideLongNames, setInitialPublicInstanceHideLongNames] = useState(true);
  const [initialPublicInstanceHidePublicKeys, setInitialPublicInstanceHidePublicKeys] = useState(true);
  const [initialPublicInstanceRoundTimestamps, setInitialPublicInstanceRoundTimestamps] = useState(true);
  const [initialPublicInstanceHideMessageText, setInitialPublicInstanceHideMessageText] = useState(true);
  const [initialAllowAnonymousSend, setInitialAllowAnonymousSend] = useState(false);
  // Virtual Node message replay (#6160). Same Category C pattern as cotFeed above.
  const [initialVirtualNodeReplayEnabled, setInitialVirtualNodeReplayEnabled] = useState(false);
  const [initialVirtualNodeReplayExcludeIps, setInitialVirtualNodeReplayExcludeIps] = useState('');
  // Translation settings (global)
  const [initialTranslationEnabled, setInitialTranslationEnabled] = useState(false);
  const [initialTranslationProvider, setInitialTranslationProvider] = useState<TranslationProvider>(DEFAULT_TRANSLATION_PROVIDER);
  // Every provider-owned field (URLs, model, one API key per provider), keyed
  // by settings key and driven by the provider descriptors (#5518). Admins get
  // stored keys unmasked from GET /api/settings, so an untouched key field
  // saves back the value it loaded.
  const [initialTranslationFields, setInitialTranslationFields] = useState<TranslationProviderFieldValues>(emptyTranslationProviderFieldValues);
  const [initialScheduleTimezone, setInitialScheduleTimezone] = useState('');
  const [serverTimezone, setServerTimezone] = useState('');
  const [initialTranslationDefaultLanguage, setInitialTranslationDefaultLanguage] = useState('en');
  const [initialTranslationDefaultOutgoingLanguage, setInitialTranslationDefaultOutgoingLanguage] = useState('ja');
  // Transient/derived UI state — stays as plain useState (not draft fields, see §1.3 of the Task
  // 5.3 spec).
  const [isStartingSolarRefresh, setIsStartingSolarRefresh] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [databaseType, setDatabaseType] = useState<'sqlite' | 'postgres' | 'mysql' | null>(null);
  const [firmwareOtaEnabled, setFirmwareOtaEnabled] = useState(false);
  const [isTestingApprise, setIsTestingApprise] = useState<boolean>(false);
  const [appriseTestResult, setAppriseTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [elevationTestResult, setElevationTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [elevationTesting, setElevationTesting] = useState(false);
  const { showToast } = useToast();


  // Fetch database type from health endpoint (public, no auth required)
  useEffect(() => {
    const fetchDatabaseType = async () => {
      try {
        const data = await apiService.get<{ databaseType?: 'sqlite' | 'postgres' | 'mysql'; firmwareOtaEnabled?: boolean }>('/api/health');
        if (data.databaseType) {
          setDatabaseType(data.databaseType);
        }
        setFirmwareOtaEnabled(!!data.firmwareOtaEnabled);
      } catch (error) {
        logger.error('Failed to fetch database type:', error);
      }
    };
    void fetchDatabaseType();
  }, [baseUrl]);

  // Fetch packet monitor and other server-stored settings
  useEffect(() => {
    const fetchServerSettings = async () => {
      try {
        // #4412 Phase 3 WP4(a): scoped in mode="source" (sourceQuery carries
        // ?sourceId=), unscoped in mode="global" — matches useSourceQuery()'s
        // '' return outside a SourceProvider exactly, so no separate `mode`
        // branch is needed here.
        const settings = await apiService.get<Record<string, string>>(`/api/settings${sourceQuery}`);
        {
          const enabled = settings.packet_log_enabled === '1';
          const maxCount = parseInt(settings.packet_log_max_count || '1000', 10);
          const maxAgeHours = parseInt(settings.packet_log_max_age_hours || '24', 10);
          const hideIncomplete = parseNodeDisplayBoolean('hideIncompleteNodes', settings.hideIncompleteNodes);

          updateField('packetLogEnabled', enabled);
          updateField('packetLogMaxCount', maxCount);
          updateField('packetLogMaxAgeHours', maxAgeHours);
          setInitialPacketMonitorSettings({ enabled, maxCount, maxAgeHours });

          // Load hide incomplete nodes setting
          updateField('hideIncompleteNodes', hideIncomplete);
          setHideIncompleteNodes(hideIncomplete);

          // Load homoglyph optimization setting
          const homoglyphOn = settings.homoglyphEnabled === 'true';
          updateField('homoglyphEnabled', homoglyphOn);
          setInitialHomoglyphEnabled(homoglyphOn);

          // Load link preview setting (issue #3416). Absent key => enabled.
          const linkPreviewsOn = !(settings.linkPreviewsEnabled === '0' || settings.linkPreviewsEnabled === 'false');
          updateField('linkPreviewsEnabled', linkPreviewsOn);

          // Load discard-invalid-positions (default enabled). Absent key => enabled.
          const discardInvalidOn = !(settings.discardInvalidPositions === '0' || settings.discardInvalidPositions === 'false');
          updateField('discardInvalidPositions', discardInvalidOn);

          // Load no-index (#4202). Absent key => disabled.
          const noIndexOn = settings.noIndexEnabled === '1' || settings.noIndexEnabled === 'true';
          updateField('noIndexEnabled', noIndexOn);

          // Load MeshCore channel-send auto-retry (#3979). Absent key => disabled.
          const meshcoreChannelRetryOn = settings.meshcoreChannelRetryEnabled === '1' || settings.meshcoreChannelRetryEnabled === 'true';
          updateField('meshcoreChannelRetryEnabled', meshcoreChannelRetryOn);

          // Load LocalStats interval setting
          const statsInterval = parseNodeDisplayNumber('localStatsIntervalMinutes', settings.localStatsIntervalMinutes);
          updateField('localStatsIntervalMinutes', statsInterval);
          setInitialLocalStatsIntervalMinutes(statsInterval);

          // Load the independent Node Details window (#5728), defaulting to maxNodeAgeHours.
          const effectiveMaxNodeAge = parseNodeDisplayNumber('maxNodeAgeHours', settings.maxNodeAgeHours);
          const nodeDetailsHours = parseNodeDetailsMaxAgeHours(settings.nodeDetailsMaxAgeHours, effectiveMaxNodeAge);
          updateField('nodeDetailsMaxAgeHours', nodeDetailsHours);

          // Load the TX-target window used when the node window is unlimited (#5376).
          const txTargetHours = parseTxTargetMaxAgeHoursWhenUnlimited(settings.txTargetMaxAgeHoursWhenUnlimited);
          updateField('txTargetMaxAgeHoursWhenUnlimited', txTargetHours);
          setInitialTxTargetMaxAgeHoursWhenUnlimited(txTargetHours);

          // Load MeshCore CLI console timeout (#4027). Absent/invalid => 15s default.
          const cliTimeoutParsed = parseInt(settings.meshcoreCliTimeoutSeconds || '15', 10);
          const cliTimeout = Number.isFinite(cliTimeoutParsed) ? Math.min(60, Math.max(1, cliTimeoutParsed)) : 15;
          updateField('meshcoreCliTimeoutSeconds', cliTimeout);
          setInitialMeshcoreCliTimeoutSeconds(cliTimeout);

          // #5909: cross-source hop resolution. Off unless explicitly on.
          const crossSourceHopsOn = settings.meshcoreCrossSourceHopResolution === '1' || settings.meshcoreCrossSourceHopResolution === 'true';
          updateField('meshcoreCrossSourceHopResolution', crossSourceHopsOn);
          setInitialMeshcoreCrossSourceHopResolution(crossSourceHopsOn);

          // Load remote-admin retry attempts (#4487). Absent/invalid => 1, i.e.
          // a single attempt, matching the server's own fallback exactly.
          const retryParsed = parseInt(settings.adminRetryAttempts || '1', 10);
          const retryAttempts = Number.isFinite(retryParsed) ? Math.min(10, Math.max(1, retryParsed)) : 1;
          updateField('adminRetryAttempts', retryAttempts);
          setInitialAdminRetryAttempts(retryAttempts);

          // Load Coverage Report retention window (#5277 P1 WP2). Absent/invalid
          // falls back to the 7-day default; clamped 1-90 like the server side.
          const coverageRetention = clampCoverageRetentionDays(settings.coverage_retention_days);
          updateField('coverageRetentionDays', coverageRetention);
          setInitialCoverageRetentionDays(coverageRetention);
          // Non-favorite telemetry retention (#6829): default 7, clamped 1-3650.
          const telemetryRetention = clampTelemetryRetentionDays(settings.telemetryRetentionDays);
          updateField('telemetryRetentionDays', telemetryRetention);
          setInitialTelemetryRetentionDays(telemetryRetention);
          // Direct RF Contacts retention (#6210): default 30, clamped 1-365.
          const directRfRetention = clampDirectRfRetentionDays(settings.direct_rf_contacts_retention_days);
          updateField('directRfRetentionDays', directRfRetention);
          setInitialDirectRfRetentionDays(directRfRetention);

          // Load node dimming initial values from server (#4412 Phase 3 WP4(c):
          // the trio now lands on the draft via updateField, like every other
          // Node Display field, instead of its own initialNodeDimmingSettings
          // dirty-tracker).
          updateField('nodeDimmingEnabled', parseNodeDisplayBoolean('nodeDimmingEnabled', settings.nodeDimmingEnabled));
          updateField('nodeDimmingStartHours', parseNodeDisplayNumber('nodeDimmingStartHours', settings.nodeDimmingStartHours));
          updateField('nodeDimmingMinOpacity', parseNodeDisplayNumber('nodeDimmingMinOpacity', settings.nodeDimmingMinOpacity));

          // Load analytics settings
          if (settings.analyticsProvider) {
            updateField('analyticsProvider', settings.analyticsProvider);
            setInitialAnalyticsProvider(settings.analyticsProvider);
          }
          if (settings.analyticsConfig) {
            try {
              updateField('analyticsConfig', JSON.parse(settings.analyticsConfig));
              setInitialAnalyticsConfig(settings.analyticsConfig);
            } catch { /* ignore parse errors */ }
          }

          // Load Apprise API server URL (#3012)
          const appriseApiServerUrl = typeof settings.appriseApiServerUrl === 'string'
            ? settings.appriseApiServerUrl
            : '';
          updateField('appriseApiServerUrl', appriseApiServerUrl);
          setInitialAppriseApiServerUrl(appriseApiServerUrl);

          // Load privacy disclosure links (#5156). Absent key => no link.
          const privacyPolicyUrl = typeof settings.privacyPolicyUrl === 'string' ? settings.privacyPolicyUrl : '';
          updateField('privacyPolicyUrl', privacyPolicyUrl);
          setInitialPrivacyPolicyUrl(privacyPolicyUrl);
          const termsOfServiceUrl = typeof settings.termsOfServiceUrl === 'string' ? settings.termsOfServiceUrl : '';
          updateField('termsOfServiceUrl', termsOfServiceUrl);
          setInitialTermsOfServiceUrl(termsOfServiceUrl);
          const contactUrl = typeof settings.contactUrl === 'string' ? settings.contactUrl : '';
          updateField('contactUrl', contactUrl);
          setInitialContactUrl(contactUrl);

          // Load External URL (#4437)
          const externalUrl = typeof settings.externalUrl === 'string'
            ? settings.externalUrl
            : '';
          updateField('externalUrl', externalUrl);
          setInitialExternalUrl(externalUrl);

          // Load Elevation/Terrain source settings (#4111 P3). Defaults to
          // enabled unless the server explicitly stored 'false' — mirrors
          // useElevationEnabled()'s semantics. Admins receive the unmasked
          // elevationSourceUrl value.
          const elevationEnabledOn = settings.elevationEnabled !== 'false';
          updateField('elevationEnabled', elevationEnabledOn);
          setInitialElevationEnabled(elevationEnabledOn);
          const elevationSourceUrl = typeof settings.elevationSourceUrl === 'string'
            ? settings.elevationSourceUrl
            : '';
          updateField('elevationSourceUrl', elevationSourceUrl);
          setInitialElevationSourceUrl(elevationSourceUrl);

          // Ducting overlay (#5734). Off unless stored 'true'.
          const ductingOn = settings.ductingOverlayEnabled === 'true';
          updateField('ductingOverlayEnabled', ductingOn);
          setInitialDuctingOverlayEnabled(ductingOn);

          // MQTT root directory refresh (#6337). Off unless stored 'true'.
          const rootDirOn = settings.mqttRootDirectoryRefreshEnabled === 'true';
          updateField('mqttRootDirectoryRefreshEnabled', rootDirOn);
          setInitialMqttRootDirectoryRefreshEnabled(rootDirOn);

          // ADS-B flight matching (#5374). Off unless stored 'true'; an
          // unknown feed reads as the default.
          const adsbOn = settings.adsbMatchEnabled === 'true';
          updateField('adsbMatchEnabled', adsbOn);
          setInitialAdsbMatchEnabled(adsbOn);
          const adsbFeed = isAdsbFeed(settings.adsbFeed) ? settings.adsbFeed : DEFAULT_ADSB_FEED;
          updateField('adsbFeed', adsbFeed);
          setInitialAdsbFeed(adsbFeed);
          const adsbToken = typeof settings.adsb_api_token === 'string' ? settings.adsb_api_token : '';
          updateField('adsbApiToken', adsbToken);
          setInitialAdsbApiToken(adsbToken);

          // Open-Meteo solar options (#6523). Unknown values read as the default.
          const solarToken = typeof settings.solar_open_meteo_api_token === 'string' ? settings.solar_open_meteo_api_token : '';
          updateField('solarOpenMeteoApiToken', solarToken);
          setInitialSolarOpenMeteoApiToken(solarToken);
          const solarGrid = pickSolarOption(settings.solarMonitoringGridSize, SOLAR_GRID_SIZES, DEFAULT_SOLAR_GRID_SIZE);
          updateField('solarGridSize', solarGrid);
          setInitialSolarGridSize(solarGrid);
          const solarRefresh = pickSolarOption(settings.solarMonitoringRefreshHours, SOLAR_REFRESH_HOURS, DEFAULT_SOLAR_REFRESH_HOURS);
          updateField('solarRefreshHours', solarRefresh);
          setInitialSolarRefreshHours(solarRefresh);
          const openSkyId = typeof settings.adsb_opensky_client_id === 'string' ? settings.adsb_opensky_client_id : '';
          updateField('adsbOpenSkyClientId', openSkyId);
          setInitialAdsbOpenSkyClientId(openSkyId);
          const openSkySecret = typeof settings.adsb_opensky_client_secret === 'string' ? settings.adsb_opensky_client_secret : '';
          updateField('adsbOpenSkyClientSecret', openSkySecret);
          setInitialAdsbOpenSkyClientSecret(openSkySecret);

          // Load likely-aircraft detection settings (#5364/#5365 Phase 1
          // WP5). Per-source, routed through NODE_DISPLAY_SETTING_KEYS; an
          // unset source (absent keys) falls through to
          // parseAircraftSettings' hardcoded defaults, never a global row —
          // the GET back-fill already skips every NODE_DISPLAY_SETTING_KEYS
          // key (§4.5), so a legacy global row can never leak in here.
          const aircraft = parseAircraftSettings({
            enabled: settings.aircraftDetectionEnabled,
            aglThresholdM: settings.aircraftAglThresholdMeters,
            mslThresholdM: settings.aircraftMslThresholdMeters,
          });
          updateField('aircraftDetectionEnabled', aircraft.enabled);
          setInitialAircraftDetectionEnabled(aircraft.enabled);
          updateField('aircraftAglThresholdMeters', aircraft.aglThresholdM);
          setInitialAircraftAglThresholdMeters(aircraft.aglThresholdM);
          updateField('aircraftMslThresholdMeters', aircraft.mslThresholdM);
          setInitialAircraftMslThresholdMeters(aircraft.mslThresholdM);

          // Aircraft age-out (#5364/#5365 Phase 2). Off / 24 h / ignore
          // when unset, per parseAircraftAgeOutSettings.
          const ageOut = parseAircraftAgeOutSettings({
            enabled: settings.aircraftAgeOutEnabled,
            hours: settings.aircraftAgeOutHours,
            action: settings.aircraftAgeOutAction,
          });
          updateField('aircraftAgeOutEnabled', ageOut.enabled);
          setInitialAircraftAgeOutEnabled(ageOut.enabled);
          updateField('aircraftAgeOutHours', ageOut.hours);
          setInitialAircraftAgeOutHours(ageOut.hours);
          updateField('aircraftAgeOutAction', ageOut.action);
          setInitialAircraftAgeOutAction(ageOut.action);

          // #5704: off unless explicitly 'true'.
          const positionRequests = settings.aircraftPositionRequestsEnabled === 'true';
          updateField('aircraftPositionRequestsEnabled', positionRequests);
          setInitialAircraftPositionRequestsEnabled(positionRequests);

          // Sign-flip correction (#5363). Off / 500 km / own node when unset.
          // The typed reference strings are kept as stored so a half-entered
          // point shows up for fixing rather than silently vanishing.
          const signFlip = parseSignFlipSettings({
            enabled: settings.signFlipCorrectionEnabled,
            rangeKm: settings.signFlipCorrectionRangeKm,
          });
          const signFlipSnapshot = {
            enabled: signFlip.enabled,
            rangeKm: signFlip.rangeKm,
            referenceLatitude: typeof settings.signFlipReferenceLatitude === 'string' ? settings.signFlipReferenceLatitude : '',
            referenceLongitude: typeof settings.signFlipReferenceLongitude === 'string' ? settings.signFlipReferenceLongitude : '',
          };
          updateField('signFlipCorrectionEnabled', signFlipSnapshot.enabled);
          updateField('signFlipCorrectionRangeKm', signFlipSnapshot.rangeKm);
          updateField('signFlipReferenceLatitude', signFlipSnapshot.referenceLatitude);
          updateField('signFlipReferenceLongitude', signFlipSnapshot.referenceLongitude);
          setInitialSignFlip(signFlipSnapshot);
          const lastRunAt = Number(settings.aircraftAgeOutLastRunAt);
          setAircraftAgeOutLastRun({
            at: Number.isFinite(lastRunAt) && lastRunAt > 0 ? lastRunAt : null,
            result: parseAircraftAgeOutLastResult(settings.aircraftAgeOutLastResult),
          });

          // #4934: deployment-wide Carto basemap API key. Admins receive the
          // unmasked value (it is not secret-stripped).
          const cartoApiKey = typeof settings.cartoApiKey === 'string' ? settings.cartoApiKey : '';
          updateField('cartoApiKey', cartoApiKey);
          setInitialCartoApiKey(cartoApiKey);

          // Public-instance mode (#5156). Master opts in; sub-toggles opt out.
          const publicInstanceMasterOn = settings.publicInstanceModeEnabled === '1' || settings.publicInstanceModeEnabled === 'true';
          updateField('publicInstanceModeEnabled', publicInstanceMasterOn);
          setInitialPublicInstanceModeEnabled(publicInstanceMasterOn);
          const publicInstanceHideLongNamesOn = !(settings.publicInstanceHideLongNames === '0' || settings.publicInstanceHideLongNames === 'false');
          updateField('publicInstanceHideLongNames', publicInstanceHideLongNamesOn);
          setInitialPublicInstanceHideLongNames(publicInstanceHideLongNamesOn);
          const publicInstanceHidePublicKeysOn = !(settings.publicInstanceHidePublicKeys === '0' || settings.publicInstanceHidePublicKeys === 'false');
          updateField('publicInstanceHidePublicKeys', publicInstanceHidePublicKeysOn);
          setInitialPublicInstanceHidePublicKeys(publicInstanceHidePublicKeysOn);
          const publicInstanceRoundTimestampsOn = !(settings.publicInstanceRoundTimestamps === '0' || settings.publicInstanceRoundTimestamps === 'false');
          updateField('publicInstanceRoundTimestamps', publicInstanceRoundTimestampsOn);
          setInitialPublicInstanceRoundTimestamps(publicInstanceRoundTimestampsOn);
          const publicInstanceHideMessageTextOn = !(settings.publicInstanceHideMessageText === '0' || settings.publicInstanceHideMessageText === 'false');
          updateField('publicInstanceHideMessageText', publicInstanceHideMessageTextOn);
          setInitialPublicInstanceHideMessageText(publicInstanceHideMessageTextOn);
          const allowAnonymousSendOn = settings.allowAnonymousSend === '1' || settings.allowAnonymousSend === 'true';
          updateField('allowAnonymousSend', allowAnonymousSendOn);
          setInitialAllowAnonymousSend(allowAnonymousSendOn);

          // Load ATAK/CoT feed settings (#3691 Phase 3). Default OFF; absent
          // port key => 8088.
          const cotFeedEnabledOn = settings.cotFeedEnabled === '1' || settings.cotFeedEnabled === 'true';
          updateField('cotFeedEnabled', cotFeedEnabledOn);
          setInitialCotFeedEnabled(cotFeedEnabledOn);
          const cotFeedPortParsed = parseInt(settings.cotFeedPort || '8088', 10);
          const cotFeedPort = Number.isFinite(cotFeedPortParsed) && cotFeedPortParsed > 0 ? cotFeedPortParsed : 8088;
          updateField('cotFeedPort', cotFeedPort);
          setInitialCotFeedPort(cotFeedPort);

          const scheduleTimezone = typeof settings.scheduleTimezone === 'string' ? settings.scheduleTimezone : '';
          updateField('scheduleTimezone', scheduleTimezone);
          setInitialScheduleTimezone(scheduleTimezone);

          // Load Virtual Node message replay settings (#6160). Default OFF.
          const vnReplayOn = settings.virtualNodeReplayEnabled === '1' || settings.virtualNodeReplayEnabled === 'true';
          updateField('virtualNodeReplayEnabled', vnReplayOn);
          setInitialVirtualNodeReplayEnabled(vnReplayOn);
          const vnReplayExcludeIps = typeof settings.virtualNodeReplayExcludeIps === 'string' ? settings.virtualNodeReplayExcludeIps : '';
          updateField('virtualNodeReplayExcludeIps', vnReplayExcludeIps);
          setInitialVirtualNodeReplayExcludeIps(vnReplayExcludeIps);

          // Load Translation settings
          const translationOn = settings.translationEnabled === 'true' || settings.translationEnabled === '1';
          updateField('translationEnabled', translationOn);
          setInitialTranslationEnabled(translationOn);
          const translationProvider: TranslationProvider = isTranslationProvider(settings.translationProvider)
            ? settings.translationProvider
            : DEFAULT_TRANSLATION_PROVIDER;
          updateField('translationProvider', translationProvider);
          setInitialTranslationProvider(translationProvider);
          const translationFields = emptyTranslationProviderFieldValues();
          for (const key of TRANSLATION_PROVIDER_SETTING_KEYS) {
            const stored = settings[key];
            translationFields[key] = typeof stored === 'string' ? stored : '';
            updateField(key, translationFields[key]);
          }
          setInitialTranslationFields(translationFields);
          const translationDefaultLanguage = typeof settings.translationDefaultLanguage === 'string' ? settings.translationDefaultLanguage : 'en';
          updateField('translationDefaultLanguage', translationDefaultLanguage);
          setInitialTranslationDefaultLanguage(translationDefaultLanguage);
          const translationDefaultOutgoingLanguage = typeof settings.translationDefaultOutgoingLanguage === 'string' ? settings.translationDefaultOutgoingLanguage : 'ja';
          updateField('translationDefaultOutgoingLanguage', translationDefaultOutgoingLanguage);
          setInitialTranslationDefaultOutgoingLanguage(translationDefaultOutgoingLanguage);
        }
      } catch (error) {
        logger.error('Failed to fetch server settings:', error);
      }
    };
    void fetchServerSettings();
    // The zone a blank Schedule time zone stands for (#7019). Label only.
    void (async () => {
      try {
        setServerTimezone((await apiService.getServerInfo())?.serverTimezone ?? '');
      } catch { /* the option shows no zone name */ }
    })();
    // #4412 Phase 3 WP4: sourceQuery added so switching sources re-fetches this
    // source's server-stored settings (packet monitor, homoglyph, dimming trio,
    // etc). The previous eslint-disable-next-line here existed because the
    // dimming trio read its own state as a fallback default
    // (`parseFloat(...) || nodeDimmingStartHours`) — an unlisted-but-read
    // reactive value. That's gone now that parseNodeDisplayNumber/-Boolean
    // replace the fallback pattern, so this effect has no remaining
    // undeclared dependency; `lint:ci` confirms the disable is no longer
    // needed (verified empirically, not just by inspection — see PR notes).
  }, [baseUrl, sourceQuery, setHideIncompleteNodes, updateField]);

  // Baseline: a memoized snapshot of the current context/props/initial* values, in SettingsDraft
  // shape. Replaces the old ~35-dep "update local state when props change" effect body — this
  // still genuinely reads every upstream value (the dep array stays long), but it's now a plain
  // memo with no per-field enumeration anywhere else. Category-C fields read their `initial*`
  // snapshot (set by the fetch effect above) rather than a prop/context value.
  const baseline = useMemo<SettingsDraft>(() => {
    let parsedAnalyticsConfig: Record<string, string> = {};
    try {
      parsedAnalyticsConfig = JSON.parse(initialAnalyticsConfig);
    } catch {
      /* ignore parse errors */
    }
    return {
      maxNodeAgeHours,
      nodeDetailsMaxAgeHours,
      inactiveNodeThresholdHours,
      inactiveNodeCheckIntervalMinutes,
      inactiveNodeCooldownHours,
      temperatureUnit,
      distanceUnit,
      positionHistoryLineStyle,
      telemetryVisualizationHours,
      favoriteTelemetryStorageDays,
      preferredSortField,
      preferredSortDirection,
      timeFormat,
      dateFormat,
      mapTilesetLight,
      mapTilesetDark,
      mapPinStyle,
      mapPinColorMode,
      nodeListStyle,
      iconStyle,
      neighborInfoMinZoom,
      defaultMapCenterLat,
      defaultMapCenterLon,
      defaultMapCenterZoom,
      mapCenterTargetZoom,
      mapZoomGateThreshold,
      mapClusteringEnabled,
      defaultLandingPage,
      appearanceMode,
      darkTheme,
      lightTheme,
      nodeHopsCalculation,
      preferredDashboardSortOption,
      linkPreviewsEnabled,
      discardInvalidPositions,
      noIndexEnabled,
      meshcoreChannelRetryEnabled,
      // Note: hideIncompleteNodes in the draft is inverted from showIncompleteNodes because the UI
      // checkbox says "Hide" while the context uses "show" semantics. Do the inversion here so the
      // draft-vs-baseline diff stays a plain shallow-equal.
      hideIncompleteNodes: !showIncompleteNodes,
      // Dimming trio (#4412 Phase 3 WP4c) — now ordinary Category B fields,
      // read straight from SettingsContext like nodeHopsCalculation above.
      nodeDimmingEnabled,
      nodeDimmingStartHours,
      nodeDimmingMinOpacity,
      aircraftDetectionEnabled: initialAircraftDetectionEnabled,
      aircraftAglThresholdMeters: initialAircraftAglThresholdMeters,
      aircraftMslThresholdMeters: initialAircraftMslThresholdMeters,
      aircraftAgeOutEnabled: initialAircraftAgeOutEnabled,
      aircraftPositionRequestsEnabled: initialAircraftPositionRequestsEnabled,
      aircraftAgeOutHours: initialAircraftAgeOutHours,
      aircraftAgeOutAction: initialAircraftAgeOutAction,
      signFlipCorrectionEnabled: initialSignFlip.enabled,
      signFlipCorrectionRangeKm: initialSignFlip.rangeKm,
      signFlipReferenceLatitude: initialSignFlip.referenceLatitude,
      signFlipReferenceLongitude: initialSignFlip.referenceLongitude,
      solarMonitoringEnabled,
      packetLogEnabled: initialPacketMonitorSettings.enabled,
      packetLogMaxCount: initialPacketMonitorSettings.maxCount,
      packetLogMaxAgeHours: initialPacketMonitorSettings.maxAgeHours,
      homoglyphEnabled: initialHomoglyphEnabled,
      localStatsIntervalMinutes: initialLocalStatsIntervalMinutes,
      txTargetMaxAgeHoursWhenUnlimited: initialTxTargetMaxAgeHoursWhenUnlimited,
      meshcoreCliTimeoutSeconds: initialMeshcoreCliTimeoutSeconds,
      meshcoreCrossSourceHopResolution: initialMeshcoreCrossSourceHopResolution,
      adminRetryAttempts: initialAdminRetryAttempts,
      coverageRetentionDays: initialCoverageRetentionDays,
      telemetryRetentionDays: initialTelemetryRetentionDays,
      directRfRetentionDays: initialDirectRfRetentionDays,
      analyticsProvider: initialAnalyticsProvider,
      analyticsConfig: parsedAnalyticsConfig,
      appriseApiServerUrl: initialAppriseApiServerUrl,
      privacyPolicyUrl: initialPrivacyPolicyUrl,
      termsOfServiceUrl: initialTermsOfServiceUrl,
      contactUrl: initialContactUrl,
      externalUrl: initialExternalUrl,
      elevationEnabled: initialElevationEnabled,
      elevationSourceUrl: initialElevationSourceUrl,
      ductingOverlayEnabled: initialDuctingOverlayEnabled,
      mqttRootDirectoryRefreshEnabled: initialMqttRootDirectoryRefreshEnabled,
      adsbMatchEnabled: initialAdsbMatchEnabled,
      adsbFeed: initialAdsbFeed,
      adsbApiToken: initialAdsbApiToken,
      solarOpenMeteoApiToken: initialSolarOpenMeteoApiToken,
      solarGridSize: initialSolarGridSize,
      solarRefreshHours: initialSolarRefreshHours,
      adsbOpenSkyClientId: initialAdsbOpenSkyClientId,
      adsbOpenSkyClientSecret: initialAdsbOpenSkyClientSecret,
      cartoApiKey: initialCartoApiKey,
      cotFeedEnabled: initialCotFeedEnabled,
      cotFeedPort: initialCotFeedPort,
      publicInstanceModeEnabled: initialPublicInstanceModeEnabled,
      publicInstanceHideLongNames: initialPublicInstanceHideLongNames,
      publicInstanceHidePublicKeys: initialPublicInstanceHidePublicKeys,
      publicInstanceRoundTimestamps: initialPublicInstanceRoundTimestamps,
      publicInstanceHideMessageText: initialPublicInstanceHideMessageText,
      allowAnonymousSend: initialAllowAnonymousSend,
      virtualNodeReplayEnabled: initialVirtualNodeReplayEnabled,
      virtualNodeReplayExcludeIps: initialVirtualNodeReplayExcludeIps,
      translationEnabled: initialTranslationEnabled,
      translationProvider: initialTranslationProvider,
      ...initialTranslationFields,
      translationDefaultLanguage: initialTranslationDefaultLanguage,
      translationDefaultOutgoingLanguage: initialTranslationDefaultOutgoingLanguage,
      scheduleTimezone: initialScheduleTimezone,
    };
  }, [maxNodeAgeHours, nodeDetailsMaxAgeHours, inactiveNodeThresholdHours, inactiveNodeCheckIntervalMinutes, inactiveNodeCooldownHours,
      temperatureUnit, distanceUnit, positionHistoryLineStyle, telemetryVisualizationHours, favoriteTelemetryStorageDays,
      preferredSortField, preferredSortDirection, timeFormat, dateFormat, mapTilesetLight, mapTilesetDark, mapPinStyle, mapPinColorMode, nodeListStyle,
      iconStyle, neighborInfoMinZoom, defaultMapCenterLat, defaultMapCenterLon, defaultMapCenterZoom, mapCenterTargetZoom, mapZoomGateThreshold, mapClusteringEnabled,
      defaultLandingPage, appearanceMode, darkTheme, lightTheme, nodeHopsCalculation, preferredDashboardSortOption,
      linkPreviewsEnabled, discardInvalidPositions, noIndexEnabled, meshcoreChannelRetryEnabled, showIncompleteNodes,
      nodeDimmingEnabled, nodeDimmingStartHours, nodeDimmingMinOpacity,
      initialAircraftDetectionEnabled, initialAircraftAglThresholdMeters, initialAircraftMslThresholdMeters,
      initialAircraftAgeOutEnabled, initialAircraftAgeOutHours, initialAircraftAgeOutAction, initialAircraftPositionRequestsEnabled,
      initialSignFlip,
      solarMonitoringEnabled,
      initialPacketMonitorSettings, initialHomoglyphEnabled, initialLocalStatsIntervalMinutes, initialTxTargetMaxAgeHoursWhenUnlimited,
      initialMeshcoreCliTimeoutSeconds, initialMeshcoreCrossSourceHopResolution, initialAdminRetryAttempts,
      initialCoverageRetentionDays, initialTelemetryRetentionDays, initialDirectRfRetentionDays,
      initialAnalyticsProvider, initialAnalyticsConfig, initialAppriseApiServerUrl, initialExternalUrl, initialElevationEnabled, initialElevationSourceUrl,
      initialPrivacyPolicyUrl, initialTermsOfServiceUrl, initialContactUrl,
      initialCartoApiKey, initialCotFeedEnabled, initialCotFeedPort,
      initialPublicInstanceModeEnabled, initialPublicInstanceHideLongNames, initialPublicInstanceHidePublicKeys, initialPublicInstanceRoundTimestamps, initialPublicInstanceHideMessageText, initialAllowAnonymousSend,
      initialVirtualNodeReplayEnabled, initialVirtualNodeReplayExcludeIps,
      initialDuctingOverlayEnabled, initialMqttRootDirectoryRefreshEnabled,
      initialAdsbMatchEnabled, initialAdsbFeed, initialAdsbApiToken,
      initialSolarOpenMeteoApiToken, initialSolarGridSize, initialSolarRefreshHours,
      initialAdsbOpenSkyClientId, initialAdsbOpenSkyClientSecret,
      initialTranslationEnabled, initialTranslationProvider, initialTranslationFields, initialTranslationDefaultLanguage, initialTranslationDefaultOutgoingLanguage, initialScheduleTimezone]);

  // Re-seed the draft's category-A/B fields whenever the upstream props/context values change.
  // PINNED BEHAVIOR (do not add a dirty-guard here — that would be a behavior change, out of
  // scope for this refactor, see Task 5.3 spec §2.3): this unconditionally clobbers any
  // in-progress edit to these fields whenever upstream context/props change, exactly like the
  // props-effect it replaces (old L442–482).
  //
  // Deliberately scoped to category-A/B fields only (NOT the full `baseline`, which also folds
  // in category-C `initial*` snapshots): the original props-effect never depended on `initial*`
  // values — those are seeded independently, in isolation per-field, by the server-settings fetch
  // effect above via direct `updateField` calls. Tying this effect to the full baseline instead
  // would mean an unrelated category-C fetch resolving (e.g. the elevation settings load) blows
  // away every OTHER field's in-progress edit too, which is a strictly worse, newly-introduced
  // behavior the original two-separate-effects design never had (caught by
  // SettingsTab.elevation.test.tsx's Test-button suite).
  useEffect(() => {
    dispatch({
      type: 'field',
      patch: {
        maxNodeAgeHours,
        inactiveNodeThresholdHours,
        inactiveNodeCheckIntervalMinutes,
        inactiveNodeCooldownHours,
        temperatureUnit,
        distanceUnit,
        positionHistoryLineStyle,
        telemetryVisualizationHours,
        favoriteTelemetryStorageDays,
        preferredSortField,
        preferredSortDirection,
        timeFormat,
        dateFormat,
        mapTilesetLight,
        mapTilesetDark,
        mapPinStyle,
        mapPinColorMode,
        nodeListStyle,
        iconStyle,
        neighborInfoMinZoom,
        defaultMapCenterLat,
        defaultMapCenterLon,
        defaultMapCenterZoom,
        mapCenterTargetZoom,
        mapZoomGateThreshold,
        mapClusteringEnabled,
        defaultLandingPage,
        appearanceMode,
        darkTheme,
        lightTheme,
        nodeHopsCalculation,
        preferredDashboardSortOption,
        linkPreviewsEnabled,
        discardInvalidPositions,
        noIndexEnabled,
        meshcoreChannelRetryEnabled,
        hideIncompleteNodes: !showIncompleteNodes,
        nodeDimmingEnabled,
        nodeDimmingStartHours,
        nodeDimmingMinOpacity,
        solarMonitoringEnabled,
      },
    });
  }, [maxNodeAgeHours, nodeDetailsMaxAgeHours, inactiveNodeThresholdHours, inactiveNodeCheckIntervalMinutes, inactiveNodeCooldownHours,
      temperatureUnit, distanceUnit, positionHistoryLineStyle, telemetryVisualizationHours, favoriteTelemetryStorageDays,
      preferredSortField, preferredSortDirection, timeFormat, dateFormat, mapTilesetLight, mapTilesetDark, mapPinStyle, mapPinColorMode, nodeListStyle,
      iconStyle, neighborInfoMinZoom, defaultMapCenterLat, defaultMapCenterLon, defaultMapCenterZoom, mapCenterTargetZoom, mapZoomGateThreshold, mapClusteringEnabled,
      defaultLandingPage, appearanceMode, darkTheme, lightTheme, nodeHopsCalculation, preferredDashboardSortOption,
      linkPreviewsEnabled, discardInvalidPositions, noIndexEnabled, meshcoreChannelRetryEnabled, showIncompleteNodes,
      nodeDimmingEnabled, nodeDimmingStartHours, nodeDimmingMinOpacity,
      solarMonitoringEnabled]);

  // Derived dirty flag — replaces the old ~57-dep change-detection effect + its own `hasChanges`
  // useState. hasChanges is now purely a function of (draft, baseline); the dimming trio's own
  // nodeDimmingChanged tracker is gone now that the trio is an ordinary draft field (#4412 Phase 3
  // WP4c) covered by settingsDraftEqual like every other field.
  const hasChanges = useMemo(() => !settingsDraftEqual(draft, baseline), [draft, baseline]);
  // OpenSky has no anonymous mode (#5877); the server refuses the feed without both.
  const openSkyCredsSet = draft.adsbOpenSkyClientId.trim() !== '' && draft.adsbOpenSkyClientSecret.trim() !== '';

  // Reset local state to current saved values (for SaveBar dismiss). Replaces the old ~35-dep
  // resetChanges useCallback — re-seeding the draft from `baseline` covers every draft field
  // (including the dimming trio now) in one dispatch.
  const resetChanges = useCallback(() => {
    dispatch({ type: 'reseed', next: baseline });
  }, [baseline]);

  // Category-A prop callbacks (from App.tsx) are latched through a ref kept fresh every render, so
  // `applyDraft` below stays referentially stable even if App.tsx doesn't memoize them. Category-B
  // setters (SettingsContext/UIContext) are already useCallback-stable since 5.1/5.2 and are listed
  // directly in applyDraft's own deps instead.
  const propCallbacksRef = useRef({
    onMaxNodeAgeChange, onInactiveNodeThresholdHoursChange, onInactiveNodeCheckIntervalMinutesChange,
    onInactiveNodeCooldownHoursChange, onTemperatureUnitChange, onDistanceUnitChange, onPositionHistoryLineStyleChange,
    onTelemetryVisualizationChange, onFavoriteTelemetryStorageDaysChange, onPreferredSortFieldChange,
    onPreferredSortDirectionChange, onTimeFormatChange, onDateFormatChange, onMapTilesetsChange, onMapPinStyleChange, onMapPinColorModeChange, onNodeListStyleChange,
    onIconStyleChange, onSolarMonitoringEnabledChange,
  });
  propCallbacksRef.current = {
    onMaxNodeAgeChange, onInactiveNodeThresholdHoursChange, onInactiveNodeCheckIntervalMinutesChange,
    onInactiveNodeCooldownHoursChange, onTemperatureUnitChange, onDistanceUnitChange, onPositionHistoryLineStyleChange,
    onTelemetryVisualizationChange, onFavoriteTelemetryStorageDaysChange, onPreferredSortFieldChange,
    onPreferredSortDirectionChange, onTimeFormatChange, onDateFormatChange, onMapTilesetsChange, onMapPinStyleChange, onMapPinColorModeChange, onNodeListStyleChange,
    onIconStyleChange, onSolarMonitoringEnabledChange,
  };

  // Collects every propagation call (onXxxChange prop callbacks + context setters + initial*
  // snapshot updates) into one stable callback — this is what lets handleSave reach
  // `[draft, applyDraft]` instead of ~90 changing values.
  const applyDraft = useCallback((d: SettingsDraft) => {
    const cb = propCallbacksRef.current;
    cb.onMaxNodeAgeChange(d.maxNodeAgeHours);
    setNodeDetailsMaxAgeHours(d.nodeDetailsMaxAgeHours);
    cb.onInactiveNodeThresholdHoursChange(d.inactiveNodeThresholdHours);
    cb.onInactiveNodeCheckIntervalMinutesChange(d.inactiveNodeCheckIntervalMinutes);
    cb.onInactiveNodeCooldownHoursChange(d.inactiveNodeCooldownHours);
    cb.onTemperatureUnitChange(d.temperatureUnit);
    cb.onDistanceUnitChange(d.distanceUnit);
    cb.onPositionHistoryLineStyleChange(d.positionHistoryLineStyle);
    cb.onTelemetryVisualizationChange(d.telemetryVisualizationHours);
    cb.onFavoriteTelemetryStorageDaysChange(d.favoriteTelemetryStorageDays);
    cb.onPreferredSortFieldChange(d.preferredSortField);
    cb.onPreferredSortDirectionChange(d.preferredSortDirection);
    cb.onTimeFormatChange(d.timeFormat);
    cb.onDateFormatChange(d.dateFormat);
    cb.onMapTilesetsChange(d.mapTilesetLight, d.mapTilesetDark);
    cb.onMapPinStyleChange(d.mapPinStyle);
    cb.onMapPinColorModeChange(d.mapPinColorMode);
    cb.onNodeListStyleChange(d.nodeListStyle);
    cb.onIconStyleChange(d.iconStyle);
    cb.onSolarMonitoringEnabledChange(d.solarMonitoringEnabled);

    setNeighborInfoMinZoom(d.neighborInfoMinZoom);
    setDefaultMapCenterLat(d.defaultMapCenterLat);
    setDefaultMapCenterLon(d.defaultMapCenterLon);
    setDefaultMapCenterZoom(d.defaultMapCenterZoom);
    setMapCenterTargetZoom(d.mapCenterTargetZoom);
    setMapZoomGateThreshold(d.mapZoomGateThreshold);
    setMapClusteringEnabled(d.mapClusteringEnabled);
    setDefaultLandingPage(d.defaultLandingPage);
    setAppearanceMode(d.appearanceMode);
    setDarkTheme(d.darkTheme);
    setLightTheme(d.lightTheme);
    setNodeHopsCalculation(d.nodeHopsCalculation);
    setPreferredDashboardSortOption(d.preferredDashboardSortOption);
    setLinkPreviewsEnabled(d.linkPreviewsEnabled);
    setDiscardInvalidPositions(d.discardInvalidPositions);
    setNoIndexEnabled(d.noIndexEnabled);
    setMeshcoreChannelRetryEnabled(d.meshcoreChannelRetryEnabled);
    setHideIncompleteNodes(d.hideIncompleteNodes);
    setNodeDimmingEnabled(d.nodeDimmingEnabled);
    setNodeDimmingStartHours(d.nodeDimmingStartHours);
    setNodeDimmingMinOpacity(d.nodeDimmingMinOpacity);

    // Update initial* snapshots for category-C fields after successful save
    setInitialAircraftDetectionEnabled(d.aircraftDetectionEnabled);
    setInitialAircraftAglThresholdMeters(d.aircraftAglThresholdMeters);
    setInitialAircraftMslThresholdMeters(d.aircraftMslThresholdMeters);
    setInitialAircraftAgeOutEnabled(d.aircraftAgeOutEnabled);
    setInitialAircraftPositionRequestsEnabled(d.aircraftPositionRequestsEnabled);
    setInitialAircraftAgeOutHours(d.aircraftAgeOutHours);
    setInitialAircraftAgeOutAction(d.aircraftAgeOutAction);
    setInitialSignFlip({
      enabled: d.signFlipCorrectionEnabled,
      rangeKm: d.signFlipCorrectionRangeKm,
      referenceLatitude: d.signFlipReferenceLatitude,
      referenceLongitude: d.signFlipReferenceLongitude,
    });
    setInitialPacketMonitorSettings({ enabled: d.packetLogEnabled, maxCount: d.packetLogMaxCount, maxAgeHours: d.packetLogMaxAgeHours });
    setInitialHomoglyphEnabled(d.homoglyphEnabled);
    setInitialLocalStatsIntervalMinutes(d.localStatsIntervalMinutes);
    setInitialTxTargetMaxAgeHoursWhenUnlimited(d.txTargetMaxAgeHoursWhenUnlimited);
    setInitialMeshcoreCliTimeoutSeconds(d.meshcoreCliTimeoutSeconds);
    setInitialMeshcoreCrossSourceHopResolution(d.meshcoreCrossSourceHopResolution);
    setInitialAdminRetryAttempts(d.adminRetryAttempts);
    setInitialCoverageRetentionDays(d.coverageRetentionDays);
    setInitialTelemetryRetentionDays(d.telemetryRetentionDays);
    setTelemetryRetentionDays(d.telemetryRetentionDays);
    setInitialDirectRfRetentionDays(d.directRfRetentionDays);
    setInitialAnalyticsProvider(d.analyticsProvider);
    setInitialAnalyticsConfig(JSON.stringify(d.analyticsConfig));
    setInitialAppriseApiServerUrl(d.appriseApiServerUrl.trim());
    setInitialPrivacyPolicyUrl(d.privacyPolicyUrl.trim());
    setInitialTermsOfServiceUrl(d.termsOfServiceUrl.trim());
    setInitialContactUrl(d.contactUrl.trim());
    setInitialExternalUrl(d.externalUrl.trim());
    setInitialElevationEnabled(d.elevationEnabled);
    setInitialElevationSourceUrl(d.elevationSourceUrl.trim());
    setInitialDuctingOverlayEnabled(d.ductingOverlayEnabled);
    setInitialMqttRootDirectoryRefreshEnabled(d.mqttRootDirectoryRefreshEnabled);
    setInitialAdsbMatchEnabled(d.adsbMatchEnabled);
    setInitialAdsbFeed(d.adsbFeed);
    setInitialAdsbApiToken(d.adsbApiToken.trim());
    setInitialSolarOpenMeteoApiToken(d.solarOpenMeteoApiToken.trim());
    setInitialSolarGridSize(d.solarGridSize);
    setInitialSolarRefreshHours(d.solarRefreshHours);
    setInitialAdsbOpenSkyClientId(d.adsbOpenSkyClientId.trim());
    setInitialAdsbOpenSkyClientSecret(d.adsbOpenSkyClientSecret.trim());
    setInitialCartoApiKey(d.cartoApiKey.trim());
    setInitialCotFeedEnabled(d.cotFeedEnabled);
    setInitialCotFeedPort(d.cotFeedPort);
    setInitialPublicInstanceModeEnabled(d.publicInstanceModeEnabled);
    setInitialPublicInstanceHideLongNames(d.publicInstanceHideLongNames);
    setInitialPublicInstanceHidePublicKeys(d.publicInstanceHidePublicKeys);
    setInitialPublicInstanceRoundTimestamps(d.publicInstanceRoundTimestamps);
    setInitialPublicInstanceHideMessageText(d.publicInstanceHideMessageText);
    setInitialAllowAnonymousSend(d.allowAnonymousSend);
    setInitialVirtualNodeReplayEnabled(d.virtualNodeReplayEnabled);
    setInitialVirtualNodeReplayExcludeIps(d.virtualNodeReplayExcludeIps.trim());
    setInitialTranslationEnabled(d.translationEnabled);
    setInitialTranslationProvider(d.translationProvider);
    const savedTranslationFields = emptyTranslationProviderFieldValues();
    for (const key of TRANSLATION_PROVIDER_SETTING_KEYS) savedTranslationFields[key] = d[key].trim();
    setInitialTranslationFields(savedTranslationFields);
    setInitialTranslationDefaultLanguage(d.translationDefaultLanguage.trim());
    setInitialTranslationDefaultOutgoingLanguage(d.translationDefaultOutgoingLanguage.trim());
    setInitialScheduleTimezone(d.scheduleTimezone);
  }, [setNeighborInfoMinZoom, setTelemetryRetentionDays, setDefaultMapCenterLat, setDefaultMapCenterLon, setDefaultMapCenterZoom,
      setMapCenterTargetZoom, setMapZoomGateThreshold, setMapClusteringEnabled, setDefaultLandingPage, setAppearanceMode, setDarkTheme, setLightTheme,
      setNodeHopsCalculation, setPreferredDashboardSortOption, setLinkPreviewsEnabled, setDiscardInvalidPositions,
      setNoIndexEnabled, setMeshcoreChannelRetryEnabled, setHideIncompleteNodes,
      setNodeDimmingEnabled, setNodeDimmingStartHours, setNodeDimmingMinOpacity, setNodeDetailsMaxAgeHours]);

  const handleSave = useCallback(async () => {
    setIsSaving(true);
    try {
      const systemIsDark = typeof window !== 'undefined' && window.matchMedia
        ? window.matchMedia('(prefers-color-scheme: dark)').matches
        : true;
      const effectiveTheme = computeEffectiveTheme(draft.appearanceMode, draft.darkTheme, draft.lightTheme);
      const effectiveTileset = getEffectiveTileset(draft.appearanceMode, draft.mapTilesetDark, draft.mapTilesetLight, systemIsDark);
      const settings = {
        maxNodeAgeHours: draft.maxNodeAgeHours,
        inactiveNodeThresholdHours: draft.inactiveNodeThresholdHours,
        inactiveNodeCheckIntervalMinutes: draft.inactiveNodeCheckIntervalMinutes,
        inactiveNodeCooldownHours: draft.inactiveNodeCooldownHours,
        temperatureUnit: draft.temperatureUnit,
        distanceUnit: draft.distanceUnit,
        positionHistoryLineStyle: draft.positionHistoryLineStyle,
        telemetryVisualizationHours: draft.telemetryVisualizationHours,
        favoriteTelemetryStorageDays: draft.favoriteTelemetryStorageDays,
        preferredSortField: draft.preferredSortField,
        preferredSortDirection: draft.preferredSortDirection,
        timeFormat: draft.timeFormat,
        dateFormat: draft.dateFormat,
        mapTileset: effectiveTileset,
        mapTilesetLight: draft.mapTilesetLight,
        mapTilesetDark: draft.mapTilesetDark,
        mapPinStyle: draft.mapPinStyle,
        mapPinColorMode: draft.mapPinColorMode,
        nodeListStyle: draft.nodeListStyle,
        iconStyle: draft.iconStyle,
        neighborInfoMinZoom: draft.neighborInfoMinZoom.toString(),
        defaultMapCenterLat: draft.defaultMapCenterLat !== null ? draft.defaultMapCenterLat.toString() : '',
        defaultMapCenterLon: draft.defaultMapCenterLon !== null ? draft.defaultMapCenterLon.toString() : '',
        defaultMapCenterZoom: draft.defaultMapCenterZoom !== null ? draft.defaultMapCenterZoom.toString() : '',
        mapCenterTargetZoom: draft.mapCenterTargetZoom.toString(),
        mapZoomGateThreshold: draft.mapZoomGateThreshold.toString(),
        mapClusteringEnabled: draft.mapClusteringEnabled.toString(),
        defaultLandingPage: draft.defaultLandingPage,
        theme: effectiveTheme,
        appearanceMode: draft.appearanceMode,
        darkTheme: draft.darkTheme,
        lightTheme: draft.lightTheme,
        packet_log_enabled: draft.packetLogEnabled ? '1' : '0',
        packet_log_max_count: draft.packetLogMaxCount.toString(),
        packet_log_max_age_hours: draft.packetLogMaxAgeHours.toString(),
        solarMonitoringEnabled: draft.solarMonitoringEnabled ? '1' : '0',
        solarMonitoringGridSize: draft.solarGridSize,
        solarMonitoringRefreshHours: draft.solarRefreshHours,
        solar_open_meteo_api_token: draft.solarOpenMeteoApiToken.trim(),
        linkPreviewsEnabled: draft.linkPreviewsEnabled ? '1' : '0',
        discardInvalidPositions: draft.discardInvalidPositions ? '1' : '0',
        noIndexEnabled: draft.noIndexEnabled ? '1' : '0',
        meshcoreChannelRetryEnabled: draft.meshcoreChannelRetryEnabled ? '1' : '0',
        hideIncompleteNodes: draft.hideIncompleteNodes ? '1' : '0',
        homoglyphEnabled: String(draft.homoglyphEnabled),
        localStatsIntervalMinutes: draft.localStatsIntervalMinutes.toString(),
        nodeDetailsMaxAgeHours: draft.nodeDetailsMaxAgeHours.toString(),
        txTargetMaxAgeHoursWhenUnlimited: draft.txTargetMaxAgeHoursWhenUnlimited.toString(),
        meshcoreCliTimeoutSeconds: draft.meshcoreCliTimeoutSeconds.toString(),
        meshcoreCrossSourceHopResolution: draft.meshcoreCrossSourceHopResolution ? '1' : '0',
        adminRetryAttempts: draft.adminRetryAttempts.toString(),
        coverage_retention_days: String(clampCoverageRetentionDays(draft.coverageRetentionDays)),
        telemetryRetentionDays: String(clampTelemetryRetentionDays(draft.telemetryRetentionDays)),
        direct_rf_contacts_retention_days: String(clampDirectRfRetentionDays(draft.directRfRetentionDays)),
        nodeHopsCalculation: draft.nodeHopsCalculation,
        nodeDimmingEnabled: draft.nodeDimmingEnabled ? '1' : '0',
        nodeDimmingStartHours: draft.nodeDimmingStartHours.toString(),
        nodeDimmingMinOpacity: draft.nodeDimmingMinOpacity.toString(),
        // Likely-aircraft detection (#5364/#5365 Phase 1 WP5). Stored as
        // 'true'/'false' (not the '0'/'1' of the seeded Node Display
        // booleans above), matching elevationEnabled/autoFavoriteEnabled —
        // these three are unseeded (AIRCRAFT_NODE_DISPLAY_KEYS), not part of
        // migration 131's frozen ten. The partition below still routes them
        // to the scoped POST because they are in NODE_DISPLAY_SETTING_KEYS.
        aircraftDetectionEnabled: draft.aircraftDetectionEnabled ? 'true' : 'false',
        aircraftAglThresholdMeters: String(draft.aircraftAglThresholdMeters),
        aircraftMslThresholdMeters: String(draft.aircraftMslThresholdMeters),
        // Aircraft age-out (#5364/#5365 Phase 2). The server-written
        // aircraftAgeOutLastRunAt/LastResult are never posted.
        aircraftAgeOutEnabled: draft.aircraftAgeOutEnabled ? 'true' : 'false',
        aircraftPositionRequestsEnabled: draft.aircraftPositionRequestsEnabled ? 'true' : 'false',
        aircraftAgeOutHours: String(draft.aircraftAgeOutHours),
        aircraftAgeOutAction: draft.aircraftAgeOutAction,
        // Sign-flip correction (#5363), per-source via NODE_DISPLAY_SETTING_KEYS.
        signFlipCorrectionEnabled: draft.signFlipCorrectionEnabled ? 'true' : 'false',
        signFlipCorrectionRangeKm: String(clampSignFlipRangeKm(draft.signFlipCorrectionRangeKm)),
        signFlipReferenceLatitude: draft.signFlipReferenceLatitude.trim(),
        signFlipReferenceLongitude: draft.signFlipReferenceLongitude.trim(),
        analyticsProvider: draft.analyticsProvider,
        analyticsConfig: JSON.stringify(draft.analyticsConfig),
        appriseApiServerUrl: draft.appriseApiServerUrl.trim(),
        privacyPolicyUrl: draft.privacyPolicyUrl.trim(),
        termsOfServiceUrl: draft.termsOfServiceUrl.trim(),
        contactUrl: draft.contactUrl.trim(),
        externalUrl: draft.externalUrl.trim(),
        elevationEnabled: draft.elevationEnabled ? 'true' : 'false',
        elevationSourceUrl: draft.elevationSourceUrl.trim(),
        ductingOverlayEnabled: draft.ductingOverlayEnabled ? 'true' : 'false',
        mqttRootDirectoryRefreshEnabled: draft.mqttRootDirectoryRefreshEnabled ? 'true' : 'false',
        adsbMatchEnabled: draft.adsbMatchEnabled ? 'true' : 'false',
        adsbFeed: draft.adsbFeed,
        adsb_api_token: draft.adsbApiToken.trim(),
        adsb_opensky_client_id: draft.adsbOpenSkyClientId.trim(),
        adsb_opensky_client_secret: draft.adsbOpenSkyClientSecret.trim(),
        cartoApiKey: draft.cartoApiKey.trim(),
        cotFeedEnabled: draft.cotFeedEnabled ? '1' : '0',
        cotFeedPort: String(draft.cotFeedPort),
        publicInstanceModeEnabled: draft.publicInstanceModeEnabled ? '1' : '0',
        publicInstanceHideLongNames: draft.publicInstanceHideLongNames ? '1' : '0',
        publicInstanceHidePublicKeys: draft.publicInstanceHidePublicKeys ? '1' : '0',
        publicInstanceRoundTimestamps: draft.publicInstanceRoundTimestamps ? '1' : '0',
        publicInstanceHideMessageText: draft.publicInstanceHideMessageText ? '1' : '0',
        allowAnonymousSend: draft.allowAnonymousSend ? '1' : '0',
        // Virtual Node message replay (#6160). Opt-in; exclude list trimmed.
        virtualNodeReplayEnabled: draft.virtualNodeReplayEnabled ? '1' : '0',
        virtualNodeReplayExcludeIps: draft.virtualNodeReplayExcludeIps.trim(),
        translationEnabled: draft.translationEnabled ? 'true' : 'false',
        translationProvider: draft.translationProvider,
        // Provider fields (#5518). Hand-written: the persistence test reads
        // this literal, and its guard fails if a descriptor key is missing.
        translationUrl: draft.translationUrl.trim(),
        translationLibreTranslateApiKey: draft.translationLibreTranslateApiKey.trim(),
        translationOpenAiBaseUrl: draft.translationOpenAiBaseUrl.trim(),
        translationModel: draft.translationModel.trim(),
        translationOpenAiApiKey: draft.translationOpenAiApiKey.trim(),
        translationDeeplApiKey: draft.translationDeeplApiKey.trim(),
        translationDeeplUrl: draft.translationDeeplUrl.trim(),
        translationGoogleApiKey: draft.translationGoogleApiKey.trim(),
        translationDefaultLanguage: draft.translationDefaultLanguage.trim(),
        translationDefaultOutgoingLanguage: draft.translationDefaultOutgoingLanguage.trim(),
        scheduleTimezone: draft.scheduleTimezone,
      };

      // Node Display keys are per-source (#4412 Phase 3), as is the #5376
      // TX-target window; everything else keeps today's unscoped global
      // behaviour. Partition — never a second literal, the single
      // `const settings = {…}` block above is source-extracted by
      // server.settings-persistence.test.ts (which also statically executes this
      // partition to assert it routes exactly SETTINGS_TAB_PER_SOURCE_KEYS —
      // NODE_DISPLAY_SETTING_KEYS, including the three likely-aircraft keys
      // from #5364/#5365, plus the TX-target window from #5376).
      const nodeDisplayBody: Record<string, unknown> = {};
      const globalBody: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(settings)) {
        if ((SETTINGS_TAB_PER_SOURCE_KEYS as readonly string[]).includes(k)) {
          nodeDisplayBody[k] = v;
        } else {
          globalBody[k] = v;
        }
      }

      if (sourceQuery) {
        // Sequential awaits (not Promise.all): if the global POST fails, the
        // scoped one must not fire — matches today's all-or-nothing-on-throw
        // behaviour (the catch below shows settings.save_failed and skips
        // applyDraft). A failure of the SECOND POST here leaves the global
        // half already applied server-side; that's accepted and surfaced by
        // the error toast rather than rolled back.
        await csrfFetch(`${baseUrl}/api/settings`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(globalBody),
        });
        await csrfFetch(`${baseUrl}/api/settings${sourceQuery}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(nodeDisplayBody),
        });
      } else {
        // mode="global" (or no SourceProvider): byte-identical to the
        // pre-split single unscoped POST. The ten Node Display keys ride
        // along in `settings` here — that's intentional, not an oversight:
        // `sourceQuery` is empty precisely when useSourceQuery() has no
        // current source (no SourceProvider in the tree), so there is no
        // sourceId to scope those keys to. They land as plain global rows,
        // which is the same place they lived before Phase 3 split the save
        // path, and is harmless because the read path (settingsRoutes.ts GET,
        // #4412 Phase 3 D5) only ever back-fills Node Display keys from a
        // per-source row, never from this global fallback.
        await csrfFetch(`${baseUrl}/api/settings`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(settings)
        });
      }

      // Fan out to parent/context state and update category-C snapshots
      applyDraft(draft);

      // Invalidate queries that fetch settings from GET /api/settings (e.g. useTranslationSettings)
      void queryClient?.invalidateQueries({ queryKey: ['settings'] });

      showToast(t('settings.saved_success'), 'success');
    } catch (error) {
      logger.error('Error saving settings:', error);
      showToast(t('settings.save_failed'), 'error');
    } finally {
      setIsSaving(false);
    }
  }, [draft, applyDraft, sourceQuery, csrfFetch, baseUrl, showToast, t, queryClient]);

  // Register with SaveBar. The scope blocks Save while a number field is blank
  // or out of range, and Dismiss puts such a field back (#5649).
  const numberScope = useNumberInputScope();
  useSaveBar({
    id: 'settings',
    sectionName: t('settings.title'),
    hasChanges,
    isSaving,
    onSave: handleSave,
    onDismiss: resetChanges,
    numberScope
  });

  const handleTestAppriseConnection = useCallback(async () => {
    setIsTestingApprise(true);
    setAppriseTestResult(null);
    try {
      const response = await csrfFetch(`${baseUrl}/api/settings/test-apprise`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ url: draft.appriseApiServerUrl.trim() || undefined }),
      });

      if (!response.ok) {
        const errBody = await response.json().catch(() => ({}));
        setAppriseTestResult({
          ok: false,
          message: errBody.error || `HTTP ${response.status}`,
        });
        return;
      }

      const data: { ok: boolean; status?: number; error?: string; latencyMs?: number } = await response.json();
      if (data.ok) {
        setAppriseTestResult({
          ok: true,
          message: t('settings.apprise_server_test_success', 'Connected successfully ({{latency}}ms)', { latency: data.latencyMs ?? 0 }),
        });
      } else {
        setAppriseTestResult({
          ok: false,
          message: t('settings.apprise_server_test_failure', 'Connection failed: {{error}}', { error: data.error || 'Unknown error' }),
        });
      }
    } catch (error) {
      logger.error('Failed to test Apprise connection:', error);
      setAppriseTestResult({
        ok: false,
        message: t('settings.apprise_server_test_failure', 'Connection failed: {{error}}', { error: error instanceof Error ? error.message : String(error) }),
      });
    } finally {
      setIsTestingApprise(false);
    }
  }, [csrfFetch, baseUrl, draft.appriseApiServerUrl, t]);

  // Probes the (unsaved) elevation source URL via ApiService.testElevationSource
  // (#4111 P3 WP-3) — a raw fetch is banned in components per CLAUDE.md, and
  // this exercises the POST /api/elevation/test route added in Phase 1.
  //
  // An empty/whitespace field means "use the default public Terrarium
  // source" (per the field's own helper text), so Test must probe that
  // default rather than send an empty `url` — the route 400s on that with a
  // raw "Request body must include a url" message that leaked into the UI
  // (browser-validation follow-up to #4111 P3 WP-3).
  const handleTestElevation = useCallback(async () => {
    setElevationTesting(true);
    setElevationTestResult(null);
    const trimmedUrl = draft.elevationSourceUrl.trim();
    const usedDefault = trimmedUrl.length === 0;
    const effectiveUrl = usedDefault ? DEFAULT_TERRARIUM_URL : trimmedUrl;
    try {
      const result = await apiService.testElevationSource(effectiveUrl);
      setElevationTestResult(
        result.success
          ? {
              ok: true,
              message:
                t(
                  'settings.elevation_test_success',
                  'OK — {{type}}, {{elev}} m in {{ms}} ms',
                  {
                    type: result.detectedType,
                    elev: result.sampleElevation ?? 'n/a',
                    ms: result.latencyMs,
                  }
                ) + (usedDefault ? ` ${t('settings.elevation_test_default_source_suffix', '(default source)')}` : ''),
            }
          : { ok: false, message: result.error ?? t('settings.elevation_test_failure_generic', 'Test failed') }
      );
    } catch (error) {
      logger.error('Failed to test elevation source:', error);
      setElevationTestResult({ ok: false, message: error instanceof Error ? error.message : String(error) });
    } finally {
      setElevationTesting(false);
    }
  }, [draft.elevationSourceUrl, t]);

  const handleSolarRefresh = async () => {
    setIsStartingSolarRefresh(true);
    try {
      const response = await csrfFetch(`${baseUrl}/api/solar/refresh`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        }
      });

      if (!response.ok) {
        throw new Error('Failed to start solar refresh');
      }

      showToast(t('settings.solar_refresh_started'), 'success');
    } catch (error) {
      logger.error('Error starting solar refresh:', error);
      showToast(t('settings.solar_refresh_failed'), 'error');
    } finally {
      setIsStartingSolarRefresh(false);
    }
  };

  const handleReset = async () => {
    const confirmed = window.confirm(
      t('settings.confirm_reset_title') + '\n\n' +
      t('settings.confirm_reset_defaults') + '\n' +
      '• ' + t('settings.confirm_reset_max_age') + '\n' +
      '• ' + t('settings.confirm_reset_temp') + '\n' +
      '• ' + t('settings.confirm_reset_dist') + '\n' +
      '• ' + t('settings.confirm_reset_telemetry') + '\n' +
      '• ' + t('settings.confirm_reset_sort') + '\n' +
      '• ' + t('settings.confirm_reset_time') + '\n' +
      '• ' + t('settings.confirm_reset_date') + '\n' +
      '• ' + t('settings.confirm_reset_tileset') + '\n' +
      '• ' + t('settings.confirm_reset_pins') + '\n' +
      '• ' + t('settings.confirm_reset_packet') + '\n' +
      '• ' + t('settings.confirm_reset_max_packets') + '\n' +
      '• ' + t('settings.confirm_reset_packet_age') + '\n\n' +
      t('settings.confirm_reset_affects')
    );

    if (!confirmed) return;

    setIsSaving(true);
    try {
      await csrfFetch(`${baseUrl}/api/settings`, {
        method: 'DELETE'
      });

      // Set draft state to defaults
      updateField('maxNodeAgeHours', NODE_DISPLAY_NUMERIC_DEFAULTS.maxNodeAgeHours);
      updateField('nodeDetailsMaxAgeHours', NODE_DISPLAY_NUMERIC_DEFAULTS.maxNodeAgeHours);
      updateField('temperatureUnit', 'C');
      updateField('distanceUnit', 'km');
      updateField('positionHistoryLineStyle', 'spline');
      updateField('telemetryVisualizationHours', 24);
      updateField('favoriteTelemetryStorageDays', 7);
      updateField('preferredSortField', 'longName');
      updateField('preferredSortDirection', 'asc');
      updateField('timeFormat', '24');
      updateField('dateFormat', 'MM/DD/YYYY');
      updateField('scheduleTimezone', '');
      updateField('mapTilesetLight', 'osm');
      updateField('mapTilesetDark', 'cartoDark');
      updateField('mapPinStyle', 'meshmonitor');
      updateField('mapPinColorMode', 'node');
      updateField('nodeListStyle', 'monochrome');
      updateField('appearanceMode', 'system');
      updateField('darkTheme', 'mocha');
      updateField('lightTheme', 'latte');
      updateField('nodeHopsCalculation', NODE_DISPLAY_STRING_DEFAULTS.nodeHopsCalculation);
      updateField('preferredDashboardSortOption', 'custom');
      updateField('packetLogEnabled', false);
      updateField('packetLogMaxCount', 1000);
      updateField('packetLogMaxAgeHours', 24);
      updateField('solarMonitoringEnabled', false);
      updateField('solarOpenMeteoApiToken', '');
      updateField('solarGridSize', String(DEFAULT_SOLAR_GRID_SIZE));
      updateField('solarRefreshHours', String(DEFAULT_SOLAR_REFRESH_HOURS));
      setInitialSolarOpenMeteoApiToken('');
      setInitialSolarGridSize(String(DEFAULT_SOLAR_GRID_SIZE));
      setInitialSolarRefreshHours(String(DEFAULT_SOLAR_REFRESH_HOURS));
      updateField('linkPreviewsEnabled', true);
      updateField('discardInvalidPositions', true);
      updateField('meshcoreChannelRetryEnabled', false);
      updateField('coverageRetentionDays', COVERAGE_RETENTION_DEFAULT_DAYS);
      updateField('telemetryRetentionDays', TELEMETRY_RETENTION_DAYS_DEFAULT);
      updateField('directRfRetentionDays', DIRECT_RF_RETENTION_DEFAULT_DAYS);

      // Update parent component with defaults
      onMaxNodeAgeChange(NODE_DISPLAY_NUMERIC_DEFAULTS.maxNodeAgeHours);
      setNodeDetailsMaxAgeHours(NODE_DISPLAY_NUMERIC_DEFAULTS.maxNodeAgeHours);
      onTemperatureUnitChange('C');
      onDistanceUnitChange('km');
      onPositionHistoryLineStyleChange('spline');
      onTelemetryVisualizationChange(24);
      onFavoriteTelemetryStorageDaysChange(7);
      onPreferredSortFieldChange('longName');
      onPreferredSortDirectionChange('asc');
      onTimeFormatChange('24');
      onDateFormatChange('MM/DD/YYYY');
      onMapTilesetsChange('osm', 'cartoDark');
      onMapPinStyleChange('meshmonitor');
      onMapPinColorModeChange('node');
      onNodeListStyleChange('monochrome');
      setAppearanceMode('system');
      setDarkTheme('mocha');
      setLightTheme('latte');
      setNodeHopsCalculation(NODE_DISPLAY_STRING_DEFAULTS.nodeHopsCalculation);
      setPreferredDashboardSortOption('custom');
      onSolarMonitoringEnabledChange(false);
      setLinkPreviewsEnabled(true);
      setDiscardInvalidPositions(true);
      setMeshcoreChannelRetryEnabled(false);

      // Update initial packet monitor settings
      setInitialPacketMonitorSettings({ enabled: false, maxCount: 1000, maxAgeHours: 24 });
      setInitialCoverageRetentionDays(COVERAGE_RETENTION_DEFAULT_DAYS);
      setInitialTelemetryRetentionDays(TELEMETRY_RETENTION_DAYS_DEFAULT);
      setInitialDirectRfRetentionDays(DIRECT_RF_RETENTION_DEFAULT_DAYS);

      showToast(t('settings.reset_success'), 'success');
    } catch (error) {
      logger.error('Error resetting settings:', error);
      showToast(t('settings.reset_failed'), 'error');
    } finally {
      setIsSaving(false);
    }
  };
  const handlePurgeNodes = async () => {
    const confirmed = window.confirm(
      t(purgeSourceId ? 'settings.confirm_purge_nodes_title_source' : 'settings.confirm_purge_nodes_title') + '\n\n' +
      t('settings.confirm_purge_nodes_impact') + '\n' +
      '• ' + t(purgeSourceId ? 'settings.confirm_purge_nodes_item1_source' : 'settings.confirm_purge_nodes_item1') + '\n' +
      '• ' + t(purgeSourceId ? 'settings.confirm_purge_nodes_item2_source' : 'settings.confirm_purge_nodes_item2') + '\n' +
      '• ' + t('settings.confirm_purge_nodes_item3') + '\n' +
      // #4629: the purge now also clears the Auto-Traceroute / Auto-Time-Sync
      // node allowlists. That is a curated selection the user built by hand, so
      // it has to be named in the impact list rather than vanishing silently.
      '• ' + t('settings.confirm_purge_nodes_item4') + '\n\n' +
      t('settings.confirm_cannot_undo')
    );

    if (!confirmed) return;

    try {
      await apiService.purgeNodes(0, purgeSourceId ?? undefined);
      showToast(t('toast.nodes_purged'), 'success');
      setTimeout(() => window.location.reload(), 1500);
    } catch (error) {
      logger.error('Error purging nodes:', error);
      showToast(t('toast.node_purge_failed'), 'error');
    }
  };

  const handlePurgeMessages = async () => {
    const confirmed = window.confirm(
      t('settings.confirm_purge_messages_title') + '\n\n' +
      t('settings.confirm_purge_nodes_impact') + '\n' +
      '• ' + t('settings.confirm_purge_messages_item1') + '\n' +
      '• ' + t('settings.confirm_purge_messages_item2') + '\n' +
      '• ' + t('settings.confirm_purge_messages_item3') + '\n\n' +
      t('settings.confirm_cannot_undo')
    );

    if (!confirmed) return;

    try {
      await apiService.purgeMessages(0);
      showToast(t('messages.purged_success'), 'success');
      setTimeout(() => window.location.reload(), 1500);
    } catch (error) {
      logger.error('Error purging messages:', error);
      showToast(t('messages.error_purging'), 'error');
    }
  };

  const handlePurgeTraceroutes = async () => {
    const confirmed = window.confirm(
      t('settings.confirm_purge_traceroutes_title') + '\n\n' +
      t('settings.confirm_purge_nodes_impact') + '\n' +
      '• ' + t('settings.confirm_purge_traceroutes_item1') + '\n' +
      '• ' + t('settings.confirm_purge_traceroutes_item2') + '\n' +
      '• ' + t('settings.confirm_purge_traceroutes_item3') + '\n' +
      '• ' + t('settings.confirm_purge_traceroutes_item4') + '\n\n' +
      t('settings.confirm_cannot_undo')
    );

    if (!confirmed) return;

    try {
      await apiService.purgeTraceroutes(purgeSourceId);
      showToast(t('toast.traceroutes_purged'), 'success');
      setTimeout(() => window.location.reload(), 1500);
    } catch (error) {
      logger.error('Error purging traceroutes:', error);
      showToast(t('toast.traceroutes_purge_failed'), 'error');
    }
  };

  const renderThemeOptions = () => (
    <>
      <optgroup label={t('settings.theme_catppuccin')}>
        <option value="mocha">{t('settings.theme_mocha')}</option>
        <option value="macchiato">{t('settings.theme_macchiato')}</option>
        <option value="frappe">{t('settings.theme_frappe')}</option>
        <option value="latte">{t('settings.theme_latte')}</option>
      </optgroup>
      <optgroup label={t('settings.theme_popular')}>
        <option value="nord">{t('settings.theme_nord')}</option>
        <option value="dracula">{t('settings.theme_dracula')}</option>
        <option value="solarized-dark">{t('settings.theme_solarized_dark')}</option>
        <option value="solarized-light">{t('settings.theme_solarized_light')}</option>
        <option value="gruvbox-dark">{t('settings.theme_gruvbox_dark')}</option>
        <option value="gruvbox-light">{t('settings.theme_gruvbox_light')}</option>
      </optgroup>
      <optgroup label={t('settings.theme_high_contrast')}>
        <option value="high-contrast-dark">{t('settings.theme_hc_dark')}</option>
        <option value="high-contrast-light">{t('settings.theme_hc_light')}</option>
      </optgroup>
      <optgroup label={t('settings.theme_colorblind')}>
        <option value="protanopia">{t('settings.theme_protanopia')}</option>
        <option value="deuteranopia">{t('settings.theme_deuteranopia')}</option>
        <option value="tritanopia">{t('settings.theme_tritanopia')}</option>
      </optgroup>
      {customThemes.length > 0 && (
        <optgroup label={t('settings.theme_custom')}>
          {customThemes.map((customTheme) => (
            <option key={customTheme.id} value={customTheme.slug}>
              {customTheme.name}
            </option>
          ))}
        </optgroup>
      )}
    </>
  );

  return (
    <NumberInputScope scope={numberScope}>
    <div className="tab-content">
      <div className="settings-header-card">
        <img src={`${baseUrl}/logo.png`} alt="MeshMonitor Logo" className="settings-logo" />
        <div className="settings-title-section">
          <h1 className="settings-app-name">MeshMonitor</h1>
          <p className="settings-version">Version {version}</p>
        </div>
        <a
          href="https://meshmonitor.org/features/settings"
          target="_blank"
          rel="noopener noreferrer"
          style={{
            marginLeft: 'auto',
            padding: '0.5rem',
            fontSize: '1.5rem',
            color: '#89b4fa',
            textDecoration: 'none',
            display: 'flex',
            alignItems: 'center',
            gap: '0.5rem'
          }}
          title={t('settings.view_docs')}
        >
          <UiIcon name="help" />
        </a>
        <a
          href="https://ko-fi.com/yeraze"
          target="_blank"
          rel="noopener noreferrer"
          style={{
            marginLeft: '0.5rem',
            padding: '0.5rem 1rem',
            fontSize: '1rem',
            color: '#ffffff',
            backgroundColor: '#89b4fa',
            textDecoration: 'none',
            display: 'flex',
            alignItems: 'center',
            gap: '0.5rem',
            borderRadius: '6px',
            fontWeight: '500',
            transition: 'background-color 0.2s',
            border: 'none',
            cursor: 'pointer'
          }}
          title={t('settings.support')}
          onMouseEnter={(e) => e.currentTarget.style.backgroundColor = '#74a0e0'}
          onMouseLeave={(e) => e.currentTarget.style.backgroundColor = '#89b4fa'}
        >
          <UiIcon name="heart" /> {t('settings.support')}</a>
      </div>
      {mode === 'source' && <GlobalSettingsLink variant="banner" />}
      {/* Picker + form share one flex row on a landscape phone (#6211): the
          picker becomes a left rail so the form keeps the full usable height. */}
      <div className={sectionNavLayout.shell}>
      <SectionNav
        searchable
        searchPlaceholder={t('config_search.filter_settings', 'Search settings...')}
        searchLabel={t('config_search.filter_settings', 'Search settings...')}
        noMatchesLabel={t('config_search.no_sections', 'No matching sections')}
        items={settingsNavItems(t, {
          mode,
          isAdmin,
          canWriteSettings,
          databaseType,
          firmwareOtaEnabled,
          sourceType,
          canReadSources,
          canReadConfiguration,
        })}
      />
      <div className={`settings-content settings-multi-column ${sectionNavLayout.body}`}>
        {/* MQTT bridge setup (#5683 follow-up): MeshMonitor's own connection and
            filter settings for the bridge. First, because on a bridge it is the
            setup the rest depends on. It loads and saves through
            /api/sources/:id and gates itself on `sources`. */}
        {mode === 'source' && sourceType === 'mqtt_bridge' && canReadSources && purgeSourceId && (
          <MqttBridgeConfigurationView key={purgeSourceId} sourceId={purgeSourceId} />
        )}

        {show('settings-language') && <div id="settings-language" className="settings-section">
          <h3>{t('settings.language')}</h3>
          <div className="setting-item">
            <label htmlFor="language">
              {t('settings.languageDescription')}
            </label>
            <LanguageSelector
              value={language}
              onChange={onLanguageChange}
            />
          </div>
          <p className="setting-description" style={{ marginTop: '0.5rem' }}>
            {t('settings.language_contribute')}{' '}
            <a
              href="https://hosted.weblate.org/projects/meshmonitor/meshmonitor/"
              target="_blank"
              rel="noopener noreferrer"
              style={{ color: 'var(--accent-color)' }}
            >
              Weblate
            </a>
          </p>
        </div>}

        {show('settings-units') && <div id="settings-units" className="settings-section">
          <h3>{t('settings.units_and_formats')}</h3>
          <div className="setting-item">
            <label htmlFor="timeFormat">
              {t('settings.time_format_label')}
              <span className="setting-description">{t('settings.time_format_description')}</span>
            </label>
            <select
              id="timeFormat"
              value={draft.timeFormat}
              onChange={(e) => updateField('timeFormat', e.target.value as TimeFormat)}
              className="setting-input"
            >
              <option value="12">{t('settings.time_12_hour')}</option>
              <option value="24">{t('settings.time_24_hour')}</option>
            </select>
          </div>
          <div className="setting-item">
            <label htmlFor="dateFormat">
              {t('settings.date_format_label')}
              <span className="setting-description">{t('settings.date_format_description')}</span>
            </label>
            <select
              id="dateFormat"
              value={draft.dateFormat}
              onChange={(e) => updateField('dateFormat', e.target.value as DateFormat)}
              className="setting-input"
            >
              <option value="MM/DD/YYYY">{t('settings.date_mdy')}</option>
              <option value="DD/MM/YYYY">{t('settings.date_dmy')}</option>
              <option value="YYYY-MM-DD">{t('settings.date_iso')}</option>
            </select>
          </div>
          <div className="setting-item">
            <label htmlFor="scheduleTimezone">
              {t('settings.schedule_timezone_label')}
              <span className="setting-description">{t('settings.schedule_timezone_description')}</span>
            </label>
            <select
              id="scheduleTimezone"
              value={draft.scheduleTimezone}
              onChange={(e) => updateField('scheduleTimezone', e.target.value)}
              className="setting-input"
            >
              <option value="">{t('settings.schedule_timezone_server', { zone: serverTimezone || '…' })}</option>
              {timeZoneOptions(draft.scheduleTimezone).map((zone) => <option key={zone} value={zone}>{zone}</option>)}
            </select>
          </div>
          <div className="setting-item">
            <label htmlFor="temperatureUnit">
              {t('settings.temp_unit_label')}
              <span className="setting-description">{t('settings.temp_unit_description')}</span>
            </label>
            <select
              id="temperatureUnit"
              value={draft.temperatureUnit}
              onChange={(e) => updateField('temperatureUnit', e.target.value as TemperatureUnit)}
              className="setting-input"
            >
              <option value="C">{t('settings.temp_celsius')}</option>
              <option value="F">{t('settings.temp_fahrenheit')}</option>
            </select>
          </div>
          <div className="setting-item">
            <label htmlFor="distanceUnit">
              {t('settings.dist_unit_label')}
              <span className="setting-description">{t('settings.dist_unit_description')}</span>
            </label>
            <select
              id="distanceUnit"
              value={draft.distanceUnit}
              onChange={(e) => updateField('distanceUnit', e.target.value as DistanceUnit)}
              className="setting-input"
            >
              <option value="km">{t('settings.dist_km')}</option>
              <option value="mi">{t('settings.dist_mi')}</option>
            </select>
          </div>
        </div>}

        {show('settings-sorting') && <div id="settings-sorting" className="settings-section">
          <h3>{t('settings.sorting')}</h3>
          <div className="setting-item">
            <label htmlFor="preferredSortField">
              {t('settings.sort_field_label')}
              <span className="setting-description">{t('settings.sort_field_description')}</span>
            </label>
            <select
              id="preferredSortField"
              value={draft.preferredSortField}
              onChange={(e) => updateField('preferredSortField', e.target.value as SortField)}
              className="setting-input"
            >
              <option value="longName">{t('settings.sort_long_name')}</option>
              <option value="shortName">{t('settings.sort_short_name')}</option>
              <option value="id">{t('settings.sort_id')}</option>
              <option value="lastHeard">{t('settings.sort_last_heard')}</option>
              <option value="snr">{t('settings.sort_snr')}</option>
              <option value="battery">{t('settings.sort_battery')}</option>
              <option value="hwModel">{t('settings.sort_hw_model')}</option>
              <option value="hops">{t('settings.sort_hops')}</option>
            </select>
          </div>
          <div className="setting-item">
            <label htmlFor="preferredSortDirection">
              {t('settings.sort_direction_label')}
              <span className="setting-description">{t('settings.sort_direction_description')}</span>
            </label>
            <select
              id="preferredSortDirection"
              value={draft.preferredSortDirection}
              onChange={(e) => updateField('preferredSortDirection', e.target.value as SortDirection)}
              className="setting-input"
            >
              <option value="asc">{t('settings.sort_ascending')}</option>
              <option value="desc">{t('settings.sort_descending')}</option>
            </select>
          </div>
          <div className="setting-item">
            <label htmlFor="dashboardSortOption">
              {t('settings.dashboard_sort_label')}
              <span className="setting-description">{t('settings.dashboard_sort_description')}</span>
            </label>
            <select
              id="dashboardSortOption"
              value={draft.preferredDashboardSortOption}
              onChange={(e) => updateField('preferredDashboardSortOption', e.target.value as DashboardSortOption)}
              className="setting-input"
            >
              <option value="custom">{t('settings.dashboard_sort_custom')}</option>
              <option value="node-asc">{t('settings.dashboard_sort_node_asc')}</option>
              <option value="node-desc">{t('settings.dashboard_sort_node_desc')}</option>
              <option value="type-asc">{t('settings.dashboard_sort_type_asc')}</option>
              <option value="type-desc">{t('settings.dashboard_sort_type_desc')}</option>
            </select>
          </div>
        </div>}

        {show('settings-appearance') && <div id="settings-appearance" className="settings-section">
          <h3>{t('settings.appearance')}</h3>
          <div className="setting-item">
            <label htmlFor="appearanceMode">
              {t('settings.appearance_mode_label')}
              <span className="setting-description">{t('settings.appearance_mode_description')}</span>
            </label>
            <select
              id="appearanceMode"
              value={draft.appearanceMode}
              onChange={(e) => updateField('appearanceMode', e.target.value as AppearanceMode)}
              className="setting-input"
            >
              <option value="system">{t('settings.appearance_mode_system')}</option>
              <option value="dark">{t('settings.appearance_mode_dark')}</option>
              <option value="light">{t('settings.appearance_mode_light')}</option>
            </select>
          </div>
          <div className="setting-item">
            <label htmlFor="darkTheme">
              {t('settings.dark_theme_label')}
              <span className="setting-description">{t('settings.dark_theme_description')}</span>
            </label>
            <select
              id="darkTheme"
              value={draft.darkTheme}
              onChange={(e) => updateField('darkTheme', e.target.value as Theme)}
              className="setting-input"
            >
              {renderThemeOptions()}
            </select>
          </div>
          <div className="setting-item">
            <label htmlFor="lightTheme">
              {t('settings.light_theme_label')}
              <span className="setting-description">{t('settings.light_theme_description')}</span>
            </label>
            <select
              id="lightTheme"
              value={draft.lightTheme}
              onChange={(e) => updateField('lightTheme', e.target.value as Theme)}
              className="setting-input"
            >
              {renderThemeOptions()}
            </select>
          </div>
          <CustomThemeManagement />
          <div className="setting-item">
            <label htmlFor="mapPinStyle">
              {t('settings.map_pin_label')}
              <span className="setting-description">{t('settings.map_pin_description')}</span>
            </label>
            <select
              id="mapPinStyle"
              value={draft.mapPinStyle}
              onChange={(e) => updateField('mapPinStyle', e.target.value as MapPinStyle)}
              className="setting-input"
            >
              <option value="meshmonitor">{t('settings.map_pin_meshmonitor')}</option>
              <option value="official">{t('settings.map_pin_official')}</option>
            </select>
          </div>
          {/* #5018: only the official circle has a colour to choose. The
              teardrop pin is hop-coloured by construction, so offering the
              control there would imply a choice that does not exist. */}
          {draft.mapPinStyle === 'official' && (
            <div className="setting-item">
              <label htmlFor="mapPinColorMode">
                {t('settings.map_pin_color_label', 'Official Pin Color')}
                <span className="setting-description">
                  {t(
                    'settings.map_pin_color_description',
                    'What the official pin\'s color means. Node Identity gives every node the same color the Android/iOS apps use, derived from its node ID. Hop Count colors it by hop distance instead, the same scale the MeshMonitor teardrop pin uses — pick this to keep hop distance readable at a glance.',
                  )}
                </span>
              </label>
              <select
                id="mapPinColorMode"
                value={draft.mapPinColorMode}
                onChange={(e) => updateField('mapPinColorMode', e.target.value as MapPinColorMode)}
                className="setting-input"
              >
                <option value="node">{t('settings.map_pin_color_node', 'Node Identity')}</option>
                <option value="hops">{t('settings.map_pin_color_hops', 'Hop Count')}</option>
              </select>
            </div>
          )}
          <div className="setting-item">
            <label htmlFor="nodeListStyle">
              {t('settings.node_list_style_label', 'Node List Style')}
              <span className="setting-description">{t('settings.node_list_style_description', 'How node cards, message bubbles, and the popup node card are colored: Monochrome keeps the current theme look; Meshtastic Colors gives every node the same color the Android/iOS apps use (derived from its node ID); Importance shows direct and favorite nodes vividly and fades more distant hops.')}</span>
            </label>
            <select
              id="nodeListStyle"
              value={draft.nodeListStyle}
              onChange={(e) => updateField('nodeListStyle', e.target.value as NodeListStyle)}
              className="setting-input"
            >
              <option value="monochrome">{t('settings.node_list_style_monochrome', 'Monochrome (Default)')}</option>
              <option value="meshtastic">{t('settings.node_list_style_meshtastic', 'Meshtastic Colors')}</option>
              <option value="importance">{t('settings.node_list_style_importance', 'Importance')}</option>
            </select>
          </div>
          <div className="setting-item">
            <label htmlFor="iconStyle">
              {t('settings.icon_style_label', 'Icon Style')}
              <span className="setting-description">{t('settings.icon_style_description', 'Choose between modern Lucide icons or classic emoji icons throughout the interface.')}</span>
            </label>
            <select
              id="iconStyle"
              value={draft.iconStyle}
              onChange={(e) => updateField('iconStyle', e.target.value as IconStyle)}
              className="setting-input"
            >
              <option value="lucide">{t('settings.icon_style_lucide', 'Lucide (Modern)')}</option>
              <option value="emoji">{t('settings.icon_style_emoji', 'Emoji (Classic)')}</option>
            </select>
          </div>
          <TapbackEmojiSettings />
          {isAdmin && (
            <div className="setting-item">
              <label htmlFor="defaultLandingPage">
                {t('settings.default_landing_page_label', 'Default Landing Page')}
                <span className="setting-description">
                  {t('settings.default_landing_page_description', 'Page shown to users at the root URL. The Sources button always returns to the Unified view.')}
                </span>
              </label>
              <select
                id="defaultLandingPage"
                value={draft.defaultLandingPage}
                onChange={(e) => updateField('defaultLandingPage', e.target.value)}
                className="setting-input"
              >
                <option value="unified">
                  {t('settings.default_landing_page_unified', 'Unified View (default)')}
                </option>
                <option value="unified-messages">
                  {t('settings.default_landing_page_unified_messages', 'Unified Messages')}
                </option>
                <option value="unified-telemetry">
                  {t('settings.default_landing_page_unified_telemetry', 'Unified Telemetry')}
                </option>
                <option value="map-analysis">
                  {t('settings.default_landing_page_map_analysis', 'Map Analysis')}
                </option>
                <option value="reports">
                  {t('settings.default_landing_page_reports', 'Reports')}
                </option>
                {availableSources.map((src) => (
                  <option key={src.id} value={src.id}>
                    {src.name}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>}

        {show('settings-link-previews') && <div id="settings-link-previews" className="settings-section">
          <h3 style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
            <label className={settingsStyles.checkboxRow}>
              <input
                type="checkbox"
                checked={draft.linkPreviewsEnabled}
                onChange={(e) => updateField('linkPreviewsEnabled', e.target.checked)}
                style={{ cursor: 'pointer' }}
              />
              <span>{t('settings.link_previews_enabled', 'Show link previews')}</span>
            </label>
          </h3>
          <p className="setting-description">
            {t('settings.link_previews_description', 'When enabled, MeshMonitor fetches and displays a preview card (title, description, image) for the first URL in a message. The fetch is performed server-side. Disable this to stop all outbound requests to link targets — URLs still render as clickable text.')}
          </p>
        </div>}

        {show('settings-privacy') && <div id="settings-privacy" className="settings-section">
          <h3 style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
            <label className={settingsStyles.checkboxRow}>
              <input
                type="checkbox"
                checked={draft.noIndexEnabled}
                onChange={(e) => updateField('noIndexEnabled', e.target.checked)}
                style={{ cursor: 'pointer' }}
              />
              <span>{t('settings.no_index_enabled', 'Discourage search engine & LLM indexing')}</span>
            </label>
          </h3>
          <p className="setting-description">
            {t('settings.no_index_description', 'When enabled, MeshMonitor adds an "X-Robots-Tag: noindex, nofollow" header to every response and serves a disallow-all /robots.txt, asking search engines and LLM crawlers not to index this dashboard. Both are advisory — a crawler must choose to honor them. The robots.txt body is served in addition to the header because some reverse proxies (e.g. Cloudflare tunnels) strip custom headers at the edge.')}
          </p>

          {/* Disclosure links (#5156). A publicly-reachable MeshMonitor re-serves
              mesh data to anonymous visitors and to tokenless embed viewers; these
              give the operator somewhere to state the policy that applies. All
              optional — with none set, no footer link is rendered anywhere. */}
          <h4 className={settingsStyles.privacyHeading}>
            {t('settings.privacy_disclosures', 'Disclosure links')}
          </h4>
          <p className="setting-description">
            {t(
              'settings.privacy_disclosures_description',
              'Shown in the sidebar footer, on the login page, and on public embed maps. Leave a field blank to render no link. Anything you host below overrides the matching URL here.',
            )}
          </p>

          <div className="setting-item">
            <label htmlFor="privacyPolicyUrl">{t('settings.privacy_policy_url', 'Privacy policy URL')}</label>
            <input
              id="privacyPolicyUrl"
              type="url"
              inputMode="url"
              className="setting-input"
              placeholder="https://example.org/privacy"
              value={draft.privacyPolicyUrl}
              onChange={(e) => updateField('privacyPolicyUrl', e.target.value)}
            />
          </div>

          <div className="setting-item">
            <label htmlFor="termsOfServiceUrl">{t('settings.terms_url', 'Terms of service URL')}</label>
            <input
              id="termsOfServiceUrl"
              type="url"
              inputMode="url"
              className="setting-input"
              placeholder="https://example.org/terms"
              value={draft.termsOfServiceUrl}
              onChange={(e) => updateField('termsOfServiceUrl', e.target.value)}
            />
          </div>

          <div className="setting-item">
            <label htmlFor="contactUrl">{t('settings.contact_url', 'Contact URL')}</label>
            <input
              id="contactUrl"
              type="url"
              inputMode="url"
              className="setting-input"
              placeholder="https://example.org/contact"
              value={draft.contactUrl}
              onChange={(e) => updateField('contactUrl', e.target.value)}
            />
          </div>
          <p className="setting-description">
            {t(
              'settings.privacy_url_help',
              'Only http:// and https:// links are accepted — anything else is ignored rather than rendered.',
            )}
          </p>

          <h4 className={settingsStyles.privacyHeading}>
            {t('settings.privacy_hosted_documents', 'Documents hosted here')}
          </h4>
          <p className="setting-description">
            {t(
              'settings.privacy_hosted_documents_description',
              'Write or upload a document and MeshMonitor serves it at /privacy/<name>, so you do not need somewhere else to host it. Saved in the database, so it is included in system backups.',
            )}
          </p>
          <PrivacyDocumentsSection canEdit={canWriteSettings} />
        </div>}

        {show('settings-public-instance') && <div id="settings-public-instance" className="settings-section">
          <h3 style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
            <label className={settingsStyles.checkboxRow}>
              <input
                id="publicInstanceModeEnabled"
                type="checkbox"
                checked={draft.publicInstanceModeEnabled}
                onChange={(e) => updateField('publicInstanceModeEnabled', e.target.checked)}
                style={{ cursor: 'pointer' }}
              />
              <span>{t('settings.public_instance_enabled', 'Public-instance mode')}</span>
            </label>
          </h3>
          <p className="setting-description">
            {t('settings.public_instance_description', 'Limits what signed-out visitors and embed maps can see. Signed-in users are not affected. Positions are always shown only to about 1.5 km. Raw packet data and file exports are blocked for signed-out visitors.')}
          </p>
          <div className="setting-item">
            <label className={settingsStyles.checkboxRow}>
              <input
                id="publicInstanceHideLongNames"
                type="checkbox"
                checked={draft.publicInstanceHideLongNames}
                onChange={(e) => updateField('publicInstanceHideLongNames', e.target.checked)}
                disabled={!draft.publicInstanceModeEnabled}
                style={{ cursor: 'pointer' }}
              />
              <span>{t('settings.public_instance_hide_long_names', 'Hide long names (short name and node ID stay)')}</span>
            </label>
          </div>
          <div className="setting-item">
            <label className={settingsStyles.checkboxRow}>
              <input
                id="publicInstanceHidePublicKeys"
                type="checkbox"
                checked={draft.publicInstanceHidePublicKeys}
                onChange={(e) => updateField('publicInstanceHidePublicKeys', e.target.checked)}
                disabled={!draft.publicInstanceModeEnabled}
                style={{ cursor: 'pointer' }}
              />
              <span>{t('settings.public_instance_hide_public_keys', 'Hide public keys')}</span>
            </label>
          </div>
          <div className="setting-item">
            <label className={settingsStyles.checkboxRow}>
              <input
                id="publicInstanceRoundTimestamps"
                type="checkbox"
                checked={draft.publicInstanceRoundTimestamps}
                onChange={(e) => updateField('publicInstanceRoundTimestamps', e.target.checked)}
                disabled={!draft.publicInstanceModeEnabled}
                style={{ cursor: 'pointer' }}
              />
              <span>{t('settings.public_instance_round_timestamps', 'Round times down to the hour')}</span>
            </label>
          </div>
          <div className="setting-item">
            <label className={settingsStyles.checkboxRow}>
              <input
                id="publicInstanceHideMessageText"
                type="checkbox"
                checked={draft.publicInstanceHideMessageText}
                onChange={(e) => updateField('publicInstanceHideMessageText', e.target.checked)}
                disabled={!draft.publicInstanceModeEnabled}
                style={{ cursor: 'pointer' }}
              />
              <span>{t('settings.public_instance_hide_message_text', 'Hide message text')}</span>
            </label>
          </div>
          <div className="setting-item">
            <label className={settingsStyles.checkboxRow}>
              <input
                id="allowAnonymousSend"
                type="checkbox"
                checked={draft.allowAnonymousSend}
                onChange={(e) => updateField('allowAnonymousSend', e.target.checked)}
                style={{ cursor: 'pointer' }}
              />
              <span>{t('settings.allow_anonymous_send', 'Allow anonymous sending')}</span>
            </label>
            <p className={settingsStyles.txWarning} data-testid="allow-anonymous-send-warning">
              <UiIcon name="alert" />
              {t('settings.allow_anonymous_send_warning', 'Visitors who are not signed in can send messages to the mesh. This transmits over radio. It only works for channels and direct messages where the anonymous account also has write permission. Off by default.')}
            </p>
          </div>
          {draft.publicInstanceModeEnabled && draft.cotFeedEnabled && (
            <p className={settingsStyles.txWarning} data-testid="public-instance-cot-warning">
              <UiIcon name="alert" />
              {t('settings.public_instance_cot_warning')}
            </p>
          )}
        </div>}

        {show('settings-meshcore-messaging') && <div id="settings-meshcore-messaging" className="settings-section">
          <h3 style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
            <label className={settingsStyles.checkboxRow}>
              <input
                type="checkbox"
                checked={draft.meshcoreChannelRetryEnabled}
                onChange={(e) => updateField('meshcoreChannelRetryEnabled', e.target.checked)}
                style={{ cursor: 'pointer' }}
              />
              <span>{t('settings.meshcore_channel_retry_enabled', 'Auto-retry automated MeshCore channel sends')}</span>
            </label>
          </h3>
          <p className="setting-description">
            {t('settings.meshcore_channel_retry_description', 'When enabled, an AUTOMATED MeshCore channel/broadcast message (Automation Engine, Auto-Acknowledge, auto-responder, auto-announce and timer triggers) that hears no repeaters within 30 seconds is resent exactly once. User-initiated sends are never retried. This is opt-in, channel-only, and one-shot — distinct from the always-on retry for direct messages. You may occasionally see a duplicate on the mesh.')}
          </p>
          <div className="setting-item">
            <label htmlFor="meshcoreCliTimeoutSeconds">
              {t('settings.meshcore_cli_timeout_label', 'Remote CLI reply timeout (seconds)')}
              <span className="setting-description">
                {t('settings.meshcore_cli_timeout_description', 'How long the MeshCore CLI console (repeater/room-server remote admin and the local device console) waits for a reply before giving up, so you can re-fire a command. Lower it when your repeater is in direct range to avoid waiting the full default. Range 1–60s; default 15s.')}
              </span>
            </label>
            <NumberInput
              id="meshcoreCliTimeoutSeconds"
              min={1}
              max={60}
              integer
              value={draft.meshcoreCliTimeoutSeconds}
              onChange={(n) => updateField('meshcoreCliTimeoutSeconds', n)}
              className="setting-input"
            />
          </div>
          <div className="setting-item">
            <label htmlFor="meshcoreCrossSourceHopResolution" className={settingsStyles.checkboxRow}>
              <input
                id="meshcoreCrossSourceHopResolution"
                type="checkbox"
                checked={draft.meshcoreCrossSourceHopResolution}
                onChange={(e) => updateField('meshcoreCrossSourceHopResolution', e.target.checked)}
                style={{ cursor: 'pointer' }}
              />
              <span>{t('settings.meshcore_cross_source_hops_label', 'Use other sources to resolve unknown hops')}</span>
            </label>
            <p className="setting-description">
              {t('settings.meshcore_cross_source_hops_description', 'When a relay hash in a MeshCore message route matches none of this source\'s contacts, look it up in the other MeshCore sources you can read, including MQTT feeds (MQTT nodes count only once a signed advert from them has checked out). Those names are marked "via <source>", and a hash that several nodes share is shown as a guess with a question mark. Display only: nothing is sent. Off by default.')}
            </p>
          </div>
        </div>}

        {show('settings-reticulum') && mode === 'global' && <ReticulumRetentionSection />}

        {show('settings-map') && <div id="settings-map" className="settings-section">
          <h3>{t('settings.map')}</h3>
          <div className="setting-item">
            <label className={settingsStyles.checkboxRow}>
              <input
                type="checkbox"
                checked={draft.discardInvalidPositions}
                onChange={(e) => updateField('discardInvalidPositions', e.target.checked)}
                style={{ cursor: 'pointer' }}
              />
              <span>{t('settings.discard_invalid_positions', 'Discard invalid positions')}</span>
            </label>
            <span className="setting-description">
              {t('settings.discard_invalid_positions_description', 'When enabled (default), GPS fixes at Null Island (0,0) — including precision-obscured ones — are discarded on ingest across all sources. Disable to store (0,0) reports as received so you can see which nodes transmit them. Out-of-range / garbage coordinates are always discarded.')}
            </span>
          </div>
          <div className="setting-item">
            <label htmlFor="mapTilesetLight">
              {t('settings.map_tileset_light_label', 'Light Mode Tileset')}
              <span className="setting-description">{t('settings.map_tileset_light_description', 'Map style used when the light appearance is active')}</span>
            </label>
            <select
              id="mapTilesetLight"
              value={draft.mapTilesetLight}
              onChange={(e) => updateField('mapTilesetLight', e.target.value as TilesetId)}
              className="setting-input"
            >
              {getAllTilesets(customTilesets).map((tileset) => (
                <option key={tileset.id} value={tileset.id}>
                  {tileset.name} {tileset.description && `- ${tileset.description}`}
                  {tileset.isCustom && ' [Custom]'}
                </option>
              ))}
            </select>
          </div>
          <div className="setting-item">
            <label htmlFor="mapTilesetDark">
              {t('settings.map_tileset_dark_label', 'Dark Mode Tileset')}
              <span className="setting-description">{t('settings.map_tileset_dark_description', 'Map style used when the dark appearance is active')}</span>
            </label>
            <select
              id="mapTilesetDark"
              value={draft.mapTilesetDark}
              onChange={(e) => updateField('mapTilesetDark', e.target.value as TilesetId)}
              className="setting-input"
            >
              {getAllTilesets(customTilesets).map((tileset) => (
                <option key={tileset.id} value={tileset.id}>
                  {tileset.name} {tileset.description && `- ${tileset.description}`}
                  {tileset.isCustom && ' [Custom]'}
                </option>
              ))}
            </select>
          </div>
          <CustomTilesetManager />
          {/* #4934: Carto basemap API key sits with the tileset pickers it
              affects. Admin-only (server-global setting); the Map section
              itself is visible to all users, so gate the input explicitly. */}
          {isAdmin && (
            <div className="setting-item">
              <label htmlFor="cartoApiKey">
                {t('settings.carto_api_key_label', 'Carto Basemap API Key')}
                <span className="setting-description">
                  {t('settings.carto_api_key_description', 'Removes the "API key required" watermark on the Dark/Light (Carto) basemaps. Free and instant — request one at ')}
                  <a href="https://carto.com/basemaps/apikey/" target="_blank" rel="noopener noreferrer">carto.com/basemaps/apikey</a>
                  {t('settings.carto_api_key_description_suffix', '. Leave empty to use Carto keyless (watermarked) or a non-Carto basemap.')}
                </span>
              </label>
              <input
                id="cartoApiKey"
                type="text"
                value={draft.cartoApiKey}
                onChange={(e) => updateField('cartoApiKey', e.target.value)}
                placeholder={t('settings.carto_api_key_placeholder', 'Carto API key')}
                className="setting-input"
                autoComplete="off"
                spellCheck={false}
              />
            </div>
          )}
          <div className="setting-item">
            <label htmlFor="positionHistoryLineStyle">
              {t('settings.position_history_line_style_label')}
              <span className="setting-description">{t('settings.position_history_line_style_description')}</span>
            </label>
            <select
              id="positionHistoryLineStyle"
              value={draft.positionHistoryLineStyle}
              onChange={(e) => updateField('positionHistoryLineStyle', e.target.value as PositionHistoryLineStyle)}
              className="setting-input"
            >
              <option value="linear">{t('settings.position_history_line_style_linear')}</option>
              <option value="spline">{t('settings.position_history_line_style_spline')}</option>
            </select>
          </div>
          <div className="setting-item">
            <label htmlFor="neighborInfoMinZoom">
              {t('settings.neighbor_info_min_zoom_label')}
              <span className="setting-description">{t('settings.neighbor_info_min_zoom_description')}</span>
            </label>
            <NumberInput
              id="neighborInfoMinZoom"
              min={1}
              max={18}
              integer
              value={draft.neighborInfoMinZoom}
              onChange={(value) => updateField('neighborInfoMinZoom', value)}
              className="setting-input"
              style={{ width: '100px' }}
            />
          </div>
          <div className="setting-item">
            <label htmlFor="mapCenterTargetZoom">
              {t('settings.map_center_target_zoom_label')}
              <span className="setting-description">{t('settings.map_center_target_zoom_description')}</span>
            </label>
            <NumberInput
              id="mapCenterTargetZoom"
              min={1}
              max={18}
              integer
              value={draft.mapCenterTargetZoom}
              onChange={(value) => updateField('mapCenterTargetZoom', value)}
              className="setting-input"
              style={{ width: '100px' }}
            />
          </div>
          <div className="setting-item">
            <label htmlFor="mapZoomGateThreshold">
              {t('settings.map_zoom_gate_threshold_label')}
              <span className="setting-description">{t('settings.map_zoom_gate_threshold_description')}</span>
            </label>
            <NumberInput
              id="mapZoomGateThreshold"
              // #4551: 0 is a real value here ("never gate"), so this range
              // starts at 0 rather than 1 like the target-zoom field above.
              min={0}
              max={18}
              integer
              value={draft.mapZoomGateThreshold}
              onChange={(value) => updateField('mapZoomGateThreshold', value)}
              className="setting-input"
              style={{ width: '100px' }}
            />
          </div>
          <div className="setting-item">
            <label htmlFor="mapClusteringEnabled">
              {t('settings.map_clustering_enabled_label')}
              <span className="setting-description">{t('settings.map_clustering_enabled_description')}</span>
            </label>
            {/* #5404: independent of the click zoom gate above — turning this
                off removes the cluster layer but keeps the gate/spiderfy. */}
            <input
              id="mapClusteringEnabled"
              type="checkbox"
              checked={draft.mapClusteringEnabled}
              onChange={(e) => updateField('mapClusteringEnabled', e.target.checked)}
            />
          </div>
          <GeoJsonLayerManager />
          <MapStyleManager />
          {isAdmin && (
            <div className="setting-item">
              <label>
                Default Map Center
                <span className="setting-description">Set the default map position for new visitors and shared links.</span>
              </label>
              <DefaultMapCenterPicker
                lat={draft.defaultMapCenterLat}
                lon={draft.defaultMapCenterLon}
                zoom={draft.defaultMapCenterZoom}
                onSave={(lat, lon, zoom) => {
                  updateField('defaultMapCenterLat', lat);
                  updateField('defaultMapCenterLon', lon);
                  updateField('defaultMapCenterZoom', zoom);
                }}
                onClear={() => {
                  updateField('defaultMapCenterLat', null);
                  updateField('defaultMapCenterLon', null);
                  updateField('defaultMapCenterZoom', null);
                }}
              />
            </div>
          )}
          {isAdmin && (
            <div id="settings-embed">
              <h4>{t('settings.embed_maps', 'Embed Maps')}</h4>
              <EmbedSettings />
            </div>
          )}
        </div>}

        {show('settings-node-display') && <div id="settings-node-display" className="settings-section">
          <h3>{t('settings.node_display')}</h3>
          <div className="setting-item">
            <label htmlFor="maxNodeAge">
              {t('settings.node_window_label')}
              <span className="setting-description">{t('settings.node_window_description')}</span>
            </label>
            <NumberInput
              id="maxNodeAge"
              // 0 = show all (#4947): the server floor and the help text both say so,
              // so the field's floor is 0 as well (NODE_DISPLAY_RANGES.maxNodeAgeHours).
              min={0}
              max={720}
              integer
              value={draft.maxNodeAgeHours}
              onChange={(n) => updateField('maxNodeAgeHours', n)}
              className="setting-input"
            />
          </div>
          <div className="setting-item">
            <label htmlFor="nodeDetailsMaxAgeHours">
              {t('settings.node_details_window_label')}
              <span className="setting-description">{t('settings.node_details_window_description')}</span>
            </label>
            <NumberInput
              id="nodeDetailsMaxAgeHours"
              min={NODE_DETAILS_MAX_AGE_HOURS_RANGE.min}
              max={NODE_DETAILS_MAX_AGE_HOURS_RANGE.max}
              integer
              value={draft.nodeDetailsMaxAgeHours}
              onChange={(n) => updateField('nodeDetailsMaxAgeHours', n)}
              className="setting-input"
            />
          </div>
          <div className="setting-item">
            <label htmlFor="txTargetMaxAgeHoursWhenUnlimited">
              {t('settings.tx_target_window_label')}
              <span className="setting-description">{t('settings.tx_target_window_description')}</span>
              <span className={settingsStyles.txWarning} data-testid="tx-target-window-warning">
                <UiIcon name="alert" />
                {t('settings.tx_target_window_warning')}
              </span>
            </label>
            <NumberInput
              id="txTargetMaxAgeHoursWhenUnlimited"
              min={TX_TARGET_MAX_AGE_HOURS_WHEN_UNLIMITED_RANGE.min}
              max={TX_TARGET_MAX_AGE_HOURS_WHEN_UNLIMITED_RANGE.max}
              step={1}
              integer
              value={draft.txTargetMaxAgeHoursWhenUnlimited}
              onChange={(n) => updateField('txTargetMaxAgeHoursWhenUnlimited', n)}
              className="setting-input"
            />
          </div>
          <div className="setting-item">
            <label htmlFor="inactiveNodeThresholdHours">
              {t('settings.inactive_node_threshold_label')}
              <span className="setting-description">{t('settings.inactive_node_threshold_description')}</span>
            </label>
            <NumberInput
              id="inactiveNodeThresholdHours"
              min={1}
              max={720}
              integer
              value={draft.inactiveNodeThresholdHours}
              onChange={(n) => updateField('inactiveNodeThresholdHours', n)}
              className="setting-input"
            />
          </div>
          <div className="setting-item">
            <label htmlFor="inactiveNodeCheckIntervalMinutes">
              {t('settings.inactive_node_check_interval_label')}
              <span className="setting-description">{t('settings.inactive_node_check_interval_description')}</span>
            </label>
            <NumberInput
              id="inactiveNodeCheckIntervalMinutes"
              min={1}
              max={1440}
              integer
              value={draft.inactiveNodeCheckIntervalMinutes}
              onChange={(n) => updateField('inactiveNodeCheckIntervalMinutes', n)}
              className="setting-input"
            />
          </div>
          <div className="setting-item">
            <label htmlFor="inactiveNodeCooldownHours">
              {t('settings.inactive_node_cooldown_label')}
              <span className="setting-description">{t('settings.inactive_node_cooldown_description')}</span>
            </label>
            <NumberInput
              id="inactiveNodeCooldownHours"
              min={1}
              max={720}
              integer
              value={draft.inactiveNodeCooldownHours}
              onChange={(n) => updateField('inactiveNodeCooldownHours', n)}
              className="setting-input"
            />
          </div>
          {/* #4412 Phase 4 WP4: localStatsIntervalMinutes and nodeHopsCalculation are
              Meshtastic-specific node-age signals with no MeshCore equivalent. SettingsTab
              never mounts under a MeshCore route (see D1/D2 in
              docs/internal/dev-notes/PER_SOURCE_NODE_DISPLAY_PHASE4_SPEC.md), so MeshCore
              sources get their Node Display settings from MeshCoreNodeDisplaySection
              instead — these two fields render unconditionally here. */}
          <div className="setting-item">
            <label htmlFor="localStatsIntervalMinutes">
              {t('settings.local_stats_interval_label')}
              <span className="setting-description">{t('settings.local_stats_interval_description')}</span>
            </label>
            <NumberInput
              id="localStatsIntervalMinutes"
              min={0}
              max={60}
              integer
              value={draft.localStatsIntervalMinutes}
              onChange={(n) => updateField('localStatsIntervalMinutes', n)}
              className="setting-input"
            />
          </div>
          <div className="setting-item">
            <label htmlFor="nodeHopsCalculation">
              {t('settings.node_hops_calculation')}
              <span className="setting-description">{t('settings.node_hops_calculation_description')}</span>
            </label>
            <select
              id="nodeHopsCalculation"
              value={draft.nodeHopsCalculation}
              onChange={(e) => updateField('nodeHopsCalculation', e.target.value as NodeHopsCalculation)}
              className="setting-input"
            >
              <option value="nodeinfo">{t('settings.node_hops_nodeinfo')}</option>
              <option value="traceroute">{t('settings.node_hops_traceroute')}</option>
              <option value="messages">{t('settings.node_hops_messages')}</option>
            </select>
          </div>
          <HideIncompleteNodesSetting
            checked={draft.hideIncompleteNodes}
            onChange={(v) => updateField('hideIncompleteNodes', v)}
          />
          <NodeDimmingSettings
            enabled={draft.nodeDimmingEnabled}
            startHours={draft.nodeDimmingStartHours}
            minOpacity={draft.nodeDimmingMinOpacity}
            onEnabledChange={(v) => updateField('nodeDimmingEnabled', v)}
            onStartHoursChange={(n) => updateField('nodeDimmingStartHours', n)}
            onMinOpacityChange={(n) => updateField('nodeDimmingMinOpacity', n)}
          />

          {/* Likely-aircraft detection (#5364/#5365 Phase 1 WP5, spec §5.10).
              Meshtastic-only (D2/D18) — do NOT add to
              MeshCoreNodeDisplaySection.tsx; SettingsTab never mounts under a
              MeshCore route. */}
          <div className="setting-item" style={{ marginTop: '1.5rem' }}>
            <h4 style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', margin: 0 }}>
              <UiIcon name="aircraft" /> {t('settings.aircraft.title', 'Likely aircraft')}
            </h4>
          </div>
          <div className="setting-item">
            <label>
              <span style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer' }}>
                <input
                  id="aircraftDetectionEnabled"
                  type="checkbox"
                  checked={draft.aircraftDetectionEnabled}
                  onChange={(e) => updateField('aircraftDetectionEnabled', e.target.checked)}
                  style={{ cursor: 'pointer' }}
                />
                {t('settings.aircraft.detection_enabled', 'Detect likely aircraft')}
              </span>
            </label>
          </div>
          <div className="setting-item">
            <label htmlFor="aircraftAglThresholdMeters">
              {t('settings.aircraft.agl_threshold_label', 'Height above ground threshold (m)')}
            </label>
            <NumberInput
              id="aircraftAglThresholdMeters"
              min={AIRCRAFT_AGL_RANGE.min}
              max={AIRCRAFT_AGL_RANGE.max}
              step={10}
              disabled={!draft.aircraftDetectionEnabled}
              value={draft.aircraftAglThresholdMeters}
              // A typed fraction is rounded, as before; the field shows the result on blur.
              onChange={(n) => updateField('aircraftAglThresholdMeters', Math.round(n))}
              className="setting-input"
            />
          </div>
          <div className="setting-item">
            <label htmlFor="aircraftMslThresholdMeters">
              {t('settings.aircraft.msl_threshold_label', 'Fallback: altitude above sea level (m)')}
            </label>
            <NumberInput
              id="aircraftMslThresholdMeters"
              min={AIRCRAFT_MSL_RANGE.min}
              max={AIRCRAFT_MSL_RANGE.max}
              step={100}
              disabled={!draft.aircraftDetectionEnabled}
              value={draft.aircraftMslThresholdMeters}
              // A typed fraction is rounded, as before; the field shows the result on blur.
              onChange={(n) => updateField('aircraftMslThresholdMeters', Math.round(n))}
              className="setting-input"
            />
          </div>
          <div className="setting-item">
            <p className="setting-description">
              {t('settings.aircraft.help_threshold', 'A node is flagged when its reported altitude is more than this height above the terrain at its position. When terrain data is unavailable, only the sea-level fallback applies.')}
            </p>
            {!draft.elevationEnabled && (
              <p className="setting-description" style={{ color: 'var(--color-warning)' }}>
                {t('settings.aircraft.warn_elevation_disabled', 'Terrain elevation is off (Global Settings → Elevation): only the sea-level fallback is used.')}
              </p>
            )}
            <p className="setting-description">
              {t('settings.aircraft.help_effects', 'Flagged nodes get an aircraft badge on the map and can be hidden in Map Features. Auto-Favorite exclusion is set in Automation → Auto Favorite.')}
            </p>
          </div>

          {/* #5704: ask a newly flagged aircraft for its position. This one
              TRANSMITS, so it is opt-in and carries its cost beside it. */}
          <div className="setting-item" data-testid="aircraft-position-requests">
            <label>
              <span style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer' }}>
                <input
                  id="aircraftPositionRequestsEnabled"
                  type="checkbox"
                  checked={draft.aircraftPositionRequestsEnabled}
                  disabled={!draft.aircraftDetectionEnabled}
                  onChange={(e) => updateField('aircraftPositionRequestsEnabled', e.target.checked)}
                  style={{ cursor: 'pointer' }}
                />
                {t('settings.aircraft.position_requests_enabled', 'Ask new aircraft for their position')}
              </span>
            </label>
            <p className="setting-description">
              {t('settings.aircraft.position_requests_help', 'When a node is first flagged as an aircraft, MeshMonitor asks it for its position 3 times over 4 minutes so its trail shows the flight (at most 2 aircraft an hour on this source). Each request uses airtime. Meshtastic sources only.')}
            </p>
          </div>

          {/* Aircraft age-out (#5364/#5365 Phase 2). DB-only: nothing is sent
              to any radio. */}
          <div className="setting-item" data-testid="aircraft-age-out">
            <label>
              <span style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer' }}>
                <input
                  id="aircraftAgeOutEnabled"
                  type="checkbox"
                  checked={draft.aircraftAgeOutEnabled}
                  disabled={!draft.aircraftDetectionEnabled}
                  onChange={(e) => updateField('aircraftAgeOutEnabled', e.target.checked)}
                  style={{ cursor: 'pointer' }}
                />
                {t('settings.aircraft.age_out_enabled', 'Age out likely aircraft')}
              </span>
            </label>
            <p className="setting-description">
              {t('settings.aircraft.age_out_help', 'A likely aircraft not heard for this many hours is ignored or deleted. Favorites and your own node are never aged out. An ignored aircraft comes back when it sends a new position.')}
            </p>
          </div>
          <div className="setting-item">
            <label htmlFor="aircraftAgeOutHours">
              {t('settings.aircraft.age_out_hours_label', 'Age out after (hours)')}
            </label>
            <NumberInput
              id="aircraftAgeOutHours"
              min={AIRCRAFT_AGE_OUT_HOURS_RANGE.min}
              max={AIRCRAFT_AGE_OUT_HOURS_RANGE.max}
              step={1}
              disabled={!draft.aircraftDetectionEnabled || !draft.aircraftAgeOutEnabled}
              value={draft.aircraftAgeOutHours}
              // A typed fraction is rounded, as before; the field shows the result on blur.
              onChange={(n) => updateField('aircraftAgeOutHours', Math.round(n))}
              className="setting-input"
            />
          </div>
          <div className="setting-item">
            <label htmlFor="aircraftAgeOutAction">
              {t('settings.aircraft.age_out_action_label', 'Action')}
            </label>
            <select
              id="aircraftAgeOutAction"
              disabled={!draft.aircraftDetectionEnabled || !draft.aircraftAgeOutEnabled}
              value={draft.aircraftAgeOutAction}
              onChange={(e) => {
                if (isAircraftAgeOutAction(e.target.value)) updateField('aircraftAgeOutAction', e.target.value);
              }}
              className="setting-input"
            >
              <option value="ignore">{t('settings.aircraft.age_out_action_ignore', 'Ignore')}</option>
              <option value="delete">{t('settings.aircraft.age_out_action_delete', 'Delete')}</option>
            </select>
            {draft.aircraftAgeOutAction === 'delete' && (
              <p className="setting-description" style={{ color: 'var(--color-warning)' }} data-testid="aircraft-age-out-delete-warning">
                {t('settings.aircraft.age_out_delete_warning', 'Delete removes the node and all its history, including positions. Ignore can be undone.')}
              </p>
            )}
          </div>
          <div className="setting-item">
            <p className="setting-description" data-testid="aircraft-age-out-last-run">
              {aircraftAgeOutLastRun.at == null
                ? t('settings.aircraft.age_out_last_run_never', 'Last run: not yet.')
                : t('settings.aircraft.age_out_last_run', {
                    time: formatDateTime(new Date(aircraftAgeOutLastRun.at), timeFormat, dateFormat),
                    agedOut: (aircraftAgeOutLastRun.result?.agedOut ?? 0) + (aircraftAgeOutLastRun.result?.deleted ?? 0),
                    fixed: aircraftAgeOutLastRun.result?.fixed ?? 0,
                    lifted: aircraftAgeOutLastRun.result?.lifted ?? 0,
                    defaultValue: 'Last run: {{time}}. {{agedOut}} aged out, {{fixed}} reclassified as fixed, {{lifted}} returned.',
                  })}
            </p>
          </div>

          {/* Sign-flipped position correction (#5363). Display only. */}
          <SignFlipCorrectionSettings
            enabled={draft.signFlipCorrectionEnabled}
            rangeKm={draft.signFlipCorrectionRangeKm}
            referenceLatitude={draft.signFlipReferenceLatitude}
            referenceLongitude={draft.signFlipReferenceLongitude}
            distanceUnit={draft.distanceUnit}
            onEnabledChange={(v) => updateField('signFlipCorrectionEnabled', v)}
            onRangeKmChange={(v) => updateField('signFlipCorrectionRangeKm', v)}
            onReferenceLatitudeChange={(v) => updateField('signFlipReferenceLatitude', v)}
            onReferenceLongitudeChange={(v) => updateField('signFlipReferenceLongitude', v)}
          />
        </div>}

        {show('settings-telemetry') && <div id="settings-telemetry" className="settings-section">
          <h3>{t('settings.telemetry')}</h3>
          <TelemetryRetentionSettings
            visualizationHours={draft.telemetryVisualizationHours}
            favoriteStorageDays={draft.favoriteTelemetryStorageDays}
            onVisualizationHoursChange={(n) => updateField('telemetryVisualizationHours', n)}
            onFavoriteStorageDaysChange={(n) => updateField('favoriteTelemetryStorageDays', n)}
          />
          {/* Admins only: the server drops this global-only key from anyone else's save. */}
          {isAdmin && <div className="setting-item">
            <label htmlFor="telemetryRetentionDays">
              {t('settings.telemetry_retention_days', 'Telemetry retention (days)')}
              <span className="setting-description">
                {t('settings.telemetry_retention_help', 'How long the server keeps telemetry that is not favorited, for every source. Favorited charts keep their own window and never less than this one. Longer windows grow the database; lowering this value permanently deletes older telemetry on the next hourly purge. Default 7.')}
              </span>
            </label>
            <NumberInput
              id="telemetryRetentionDays"
              min={TELEMETRY_RETENTION_DAYS_MIN}
              max={TELEMETRY_RETENTION_DAYS_MAX}
              integer
              value={draft.telemetryRetentionDays}
              onChange={(n) => updateField('telemetryRetentionDays', n)}
              className="setting-input"
            />
          </div>}
        </div>}

        {show('settings-security') && <div id="settings-security" className="settings-section">
          <h3>{t('settings.security', 'Security')}</h3>
          <div className="setting-item">
            <PkiDmGlobalToggle />
          </div>
          {/* Reliable PKI default for every source (#5691). Self-saving. */}
          <div className="setting-item">
            <ReliablePkiSection scope="global" />
          </div>
          {/* Node-name anti-spam (#6382). Admin only; self-saving. */}
          <NodeNameSanitizerSection />
        </div>}

        {/* PKI DM decryption (#5683 follow-up): a MeshMonitor-side switch, moved
            here from Device Configuration. Its routes still check this source's
            `configuration` grant, so the section does too. */}
        {mode === 'source' && hasDeviceConfigurationPage(sourceType) && canReadConfiguration && (
          <PkiDmDecryptionSection
            sectionId="settings-pki-dm"
            className="settings-section"
            canWrite={canWriteConfiguration}
          />
        )}

        {/* Reliable PKI (#5691): this source's override of the global default.
            MeshMonitor behaviour for this source's own sends, so it lives on
            Settings, not Device Configuration. Meshtastic radio sources only. */}
        {mode === 'source' && hasDeviceConfigurationPage(sourceType) && purgeSourceId && (
          <ReliablePkiSection key={purgeSourceId} scope="source" sourceId={purgeSourceId} />
        )}

        {show('settings-notifications') && <div id="settings-notifications" className="settings-section">
          <h3>{t('settings.notifications_and_security')}</h3>
          <AudioNotificationSettings
            enabled={enableAudioNotifications}
            onEnabledChange={setEnableAudioNotifications}
          />
          <div className="setting-item">
            <label>
              <span style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={draft.homoglyphEnabled}
                  onChange={(e) => updateField('homoglyphEnabled', e.target.checked)}
                  style={{ cursor: 'pointer' }}
                />
                {t('settings.homoglyph_enabled')}
              </span>
              <span className="setting-description">{t('settings.homoglyph_description')}</span>
            </label>
          </div>
        </div>}

        {show('settings-packet-monitor') && <div id="settings-packet-monitor" className="settings-section">
          <h3 style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
            <label className={settingsStyles.checkboxRow}>
              <input
                type="checkbox"
                checked={draft.packetLogEnabled}
                onChange={(e) => updateField('packetLogEnabled', e.target.checked)}
                style={{ cursor: 'pointer' }}
              />
              <span>{t('settings.packet_monitor')}</span>
            </label>

          </h3>
          <p className="setting-description">{t('settings.packet_monitor_description')}</p>
          <div className="packet-monitor-settings">
            <PacketMonitorSettings
              enabled={draft.packetLogEnabled}
              maxCount={draft.packetLogMaxCount}
              maxAgeHours={draft.packetLogMaxAgeHours}
              onMaxCountChange={(count) => updateField('packetLogMaxCount', count)}
              onMaxAgeHoursChange={(hours) => updateField('packetLogMaxAgeHours', hours)}
            />
          </div>
        </div>}

        {mode === 'source' && (
          <div id="settings-solar" className="settings-section">
            <MovedSettingNote
              testId="solar-moved"
              text={t('moved.solar', 'Solar Monitoring moved to Global Settings.')}
              linkLabel={t('moved.open_global_settings', 'Open Global Settings')}
              to={`${GLOBAL_SETTINGS_PATH}#settings-solar`}
            />
          </div>
        )}

        {show('settings-solar') && isAdmin && <div id="settings-solar" className="settings-section">
          <h3 style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
            <label className={settingsStyles.checkboxRow}>
              <input
                type="checkbox"
                checked={draft.solarMonitoringEnabled}
                onChange={(e) => updateField('solarMonitoringEnabled', e.target.checked)}
                style={{ cursor: 'pointer' }}
              />
              <span>{t('settings.solar_monitoring')}</span>
            </label>
          </h3>
          <p className="setting-description">
            {t('settings.solar_open_meteo_description')}
          </p>
          {draft.solarMonitoringEnabled && (
            <>
              <SolarMonitoringSettings
                isAdmin={isAdmin}
                apiToken={draft.solarOpenMeteoApiToken}
                gridSize={draft.solarGridSize}
                refreshHours={draft.solarRefreshHours}
                onApiTokenChange={(v) => updateField('solarOpenMeteoApiToken', v)}
                onGridSizeChange={(v) => updateField('solarGridSize', v)}
                onRefreshHoursChange={(v) => updateField('solarRefreshHours', v)}
              />
              <div className="setting-item" style={{ marginTop: '1rem' }}>
                <button
                  onClick={handleSolarRefresh}
                  disabled={isStartingSolarRefresh}
                  className="save-button"
                  style={{ width: 'auto', padding: '0.5rem 1rem' }}
                >
                  {isStartingSolarRefresh ? t('settings.solar_refresh_starting') : t('settings.solar_refresh_now')}
                </button>
                <p className="setting-description" style={{ marginTop: '0.5rem' }}>
                  {t('settings.solar_refresh_now_description')}
                </p>
              </div>
            </>
          )}
        </div>}

        {show('settings-coverage-mqtt') && canWriteSettings && isCoverageMqttSourceType(sourceType) && purgeSourceId && (
          <CoverageMqttRecordingSection
            baseUrl={baseUrl}
            sourceId={purgeSourceId}
            canWrite={canWriteSettings}
            sourceType={sourceType}
          />
        )}

        {show('settings-anon-mqtt-consent') && canWriteSettings && isMqttConsentFilterSourceType(sourceType) && purgeSourceId && (
          <AnonMqttConsentSection baseUrl={baseUrl} sourceId={purgeSourceId} canWrite={canWriteSettings} />
        )}

        {show('settings-mqtt-native-send') && (sourceType === 'mqtt_bridge' || sourceType === 'mqtt_broker') && canReadSources && purgeSourceId && (
          <MqttNativeSendSection baseUrl={baseUrl} sourceId={purgeSourceId} canWrite={hasPermission('sources', 'write')} />
        )}

        {show('settings-default-source') && isAdmin && mode === 'global' && <DefaultMeshtasticSourceSection />}

        {show('settings-remote-admin') && isAdmin && <div id="settings-remote-admin" className="settings-section">
          <h3>{t('settings.remote_admin_section', 'Remote Administration')}</h3>
          <div className="setting-item">
            <label htmlFor="adminRetryAttempts">
              {t('settings.admin_retry_attempts_label', 'Admin command attempts')}
              <span className="setting-description">
                {t('settings.admin_retry_attempts_description', 'How many times a remote admin command is attempted before giving up. Only a command that gets NO reply is retried — one the node explicitly refuses is never resent. Raise this for nodes on weak or lossy links. Each extra attempt is additional airtime, so the default of 1 sends exactly once. Range 1–10; default 1.')}
              </span>
            </label>
            <NumberInput
              id="adminRetryAttempts"
              min={1}
              max={10}
              integer
              value={draft.adminRetryAttempts}
              onChange={(n) => updateField('adminRetryAttempts', n)}
              className="setting-input"
            />
          </div>
        </div>}

        {show('settings-coverage') && canWriteSettings && <div id="settings-coverage" className="settings-section">
          <h3>{t('settings.coverage_section', 'Coverage Report')}</h3>
          <div className="setting-item">
            <label htmlFor="coverageRetentionDays">
              {t('settings.coverage_retention_days', 'RF reception retention (days)')}
              <span className="setting-description">
                {t('settings.coverage_retention_help', 'How long Coverage Report RF receptions are kept before the hourly sweep deletes them. Lowering this value permanently deletes older receptions on the next sweep — that cannot be undone. Range 1-90; default 7.')}
              </span>
            </label>
            <NumberInput
              id="coverageRetentionDays"
              min={1}
              max={90}
              integer
              value={draft.coverageRetentionDays}
              onChange={(n) => updateField('coverageRetentionDays', n)}
              className="setting-input"
            />
          </div>
          <div className="setting-item">
            <label htmlFor="directRfRetentionDays">
              {t('settings.direct_rf_retention_days', 'Direct RF Contacts retention (days)')}
              <span className="setting-description">
                {t('settings.direct_rf_retention_help', 'How long the Direct RF Contacts history (nodes your radio heard at zero hops over RF) is kept before the hourly sweep deletes it. Lowering this value permanently deletes older days on the next sweep. Range 1-365; default 30.')}
              </span>
            </label>
            <NumberInput
              id="directRfRetentionDays"
              min={DIRECT_RF_RETENTION_MIN_DAYS}
              max={DIRECT_RF_RETENTION_MAX_DAYS}
              integer
              value={draft.directRfRetentionDays}
              onChange={(n) => updateField('directRfRetentionDays', n)}
              className="setting-input"
            />
          </div>
        </div>}

        {show('settings-apprise-server') && isAdmin && <div id="settings-apprise-server" className="settings-section">
          <h3>{t('settings.apprise_server_section', 'Apprise API Server')}</h3>
          <p className="setting-description">
            {t('settings.apprise_server_description', 'MeshMonitor delivers Apprise notifications through an Apprise API server, which fans out to the per-user notification service URLs (Discord, email, etc.) configured elsewhere. Override the server location below if you are running it outside the bundled container.')}
          </p>
          <div className="setting-item">
            <label htmlFor="appriseApiServerUrl">
              {t('settings.apprise_server_url_label', 'Apprise API Server URL')}
              <span className="setting-description">
                {t('settings.apprise_server_url_description', 'Leave empty if MeshMonitor\'s bundled Apprise API server is running (default for Docker installs).')}
              </span>
            </label>
            <input
              id="appriseApiServerUrl"
              type="url"
              value={draft.appriseApiServerUrl}
              onChange={(e) => updateField('appriseApiServerUrl', e.target.value)}
              placeholder="http://localhost:8000"
              className="setting-input"
              autoComplete="off"
              spellCheck={false}
            />
            <div style={{ marginTop: '0.75rem' }}>
              <button
                type="button"
                onClick={handleTestAppriseConnection}
                disabled={isTestingApprise}
                className="save-button"
                style={{ width: 'auto', padding: '0.5rem 1rem' }}
              >
                {isTestingApprise
                  ? t('settings.apprise_server_testing', 'Testing…')
                  : t('settings.apprise_server_test', 'Test Connection')}
              </button>
              {appriseTestResult && (
                <p
                  className="setting-description"
                  style={{
                    marginTop: '0.5rem',
                    color: appriseTestResult.ok ? 'var(--color-success)' : 'var(--color-error)',
                  }}
                >
                  {appriseTestResult.message}
                </p>
              )}
            </div>
          </div>
          <div className="setting-item">
            <label htmlFor="externalUrl">
              {t('settings.external_url_label', 'External URL')}
              <span className="setting-description">
                {t('settings.external_url_description', 'The absolute address this MeshMonitor is reachable at, used for links in notifications (e.g. the "View details" link in security digests). Include your base path if you run under one, e.g. https://mesh.example.com/meshmonitor. Leave empty to omit the link.')}
              </span>
            </label>
            <input
              id="externalUrl"
              type="url"
              value={draft.externalUrl}
              onChange={(e) => updateField('externalUrl', e.target.value)}
              placeholder="https://mesh.example.com"
              className="setting-input"
              autoComplete="off"
              spellCheck={false}
            />
          </div>
        </div>}

        {show('settings-elevation') && isAdmin && <div id="settings-elevation" className="settings-section">
          <h3>{t('settings.elevation_section', 'Elevation / Terrain')}</h3>
          <p className="setting-description">
            {t(
              'settings.elevation_section_description',
              'Powers the Map Analysis Link Profile tool\'s terrain chart. Elevation samples are fetched server-side from a public AWS Terrarium DEM tile source by default; you can point it at a different source below.'
            )}
          </p>
          <div className="setting-item">
            <label className={settingsStyles.checkboxRow}>
              <input
                id="elevationEnabled"
                type="checkbox"
                checked={draft.elevationEnabled}
                onChange={(e) => updateField('elevationEnabled', e.target.checked)}
                style={{ cursor: 'pointer' }}
              />
              <span>{t('settings.elevation_enabled_label', 'Enable terrain elevation')}</span>
            </label>
            <span className="setting-description">
              {t('settings.elevation_enabled_description', 'Turns off the Link Profile tool\'s terrain chart when disabled.')}
            </span>
          </div>
          <div className="setting-item">
            <label htmlFor="elevationSourceUrl">
              {t('settings.elevation_source_url_label', 'Elevation Source URL')}
              <span className="setting-description">
                {t('settings.elevation_source_url_description', 'Leave empty to use the default public AWS Terrarium source.')}
              </span>
            </label>
            <input
              id="elevationSourceUrl"
              type="text"
              value={draft.elevationSourceUrl}
              onChange={(e) => updateField('elevationSourceUrl', e.target.value)}
              placeholder={DEFAULT_TERRARIUM_URL}
              className="setting-input"
              autoComplete="off"
              spellCheck={false}
            />
            <div style={{ marginTop: '0.75rem' }}>
              <button
                type="button"
                onClick={handleTestElevation}
                disabled={elevationTesting}
                className="save-button"
                style={{ width: 'auto', padding: '0.5rem 1rem' }}
              >
                {elevationTesting
                  ? t('settings.elevation_testing', 'Testing…')
                  : t('settings.elevation_test', 'Test')}
              </button>
              {elevationTestResult && (
                <p
                  className="setting-description"
                  style={{
                    marginTop: '0.5rem',
                    color: elevationTestResult.ok ? 'var(--color-success)' : 'var(--color-error)',
                  }}
                >
                  {elevationTestResult.message}
                </p>
              )}
            </div>
          </div>
        </div>}

        {show('settings-mqtt-root-directory') && isAdmin && <div id="settings-mqtt-root-directory" className="settings-section">
          <h3>{t('settings.mqtt_root_directory_section', 'MQTT root directory refresh')}</h3>
          <p className="setting-description">
            {t(
              'settings.mqtt_root_directory_section_description',
              'The MQTT topic finder suggests community roots from a list bundled with MeshMonitor. While on, a topic search may also fetch the current list from api.meshtastic.org, at most once a day. The request is a plain GET with no location, broker, topic or user details, but it tells api.meshtastic.org (and Cloudflare, which serves it) this server\'s IP address and that someone used the finder. Nothing is sent over the mesh.'
            )}
          </p>
          <div className="setting-item">
            <label className={settingsStyles.checkboxRow}>
              <input
                id="mqttRootDirectoryRefreshEnabled"
                type="checkbox"
                checked={draft.mqttRootDirectoryRefreshEnabled}
                onChange={(e) => updateField('mqttRootDirectoryRefreshEnabled', e.target.checked)}
                style={{ cursor: 'pointer' }}
              />
              <span>{t('settings.mqtt_root_directory_enabled_label', 'Refresh the community root list (contacts api.meshtastic.org)')}</span>
            </label>
            <span className="setting-description">
              {t('settings.mqtt_root_directory_enabled_description', 'Off by default. While off, the finder uses only the bundled list and the server makes no requests for it.')}
            </span>
          </div>
        </div>}

        {show('settings-ducting') && isAdmin && <div id="settings-ducting" className="settings-section">
          <h3>{t('settings.ducting_section', 'Tropospheric ducting overlay')}</h3>
          <p className="setting-description">
            {t(
              'settings.ducting_section_description',
              'Adds a Ducting overlay to the Map tab and the Dashboard map: a NOAA GFS forecast of where the lower atmosphere bends radio signals further than usual, now and up to 72 hours ahead. While on, anyone who can view the map can use it. Each forecast step a viewer opens that the server has not cached yet costs one HTTPS request to NOAA (at most 25 per 6-hour GFS cycle). Nothing is sent over the mesh.'
            )}
          </p>
          <div className="setting-item">
            <label className={settingsStyles.checkboxRow}>
              <input
                id="ductingOverlayEnabled"
                type="checkbox"
                checked={draft.ductingOverlayEnabled}
                onChange={(e) => updateField('ductingOverlayEnabled', e.target.checked)}
                style={{ cursor: 'pointer' }}
              />
              <span>{t('settings.ducting_enabled_label', 'Enable the ducting overlay (contacts NOAA)')}</span>
            </label>
            <span className="setting-description">
              {t('settings.ducting_enabled_description', 'Off by default. While off, the map toggle is hidden and the server makes no NOAA requests for anyone.')}
            </span>
          </div>
        </div>}

        {show('settings-adsb') && isAdmin && <div id="settings-adsb" className="settings-section">
          <h3>{t('settings.adsb_section', 'Flight matching (ADS-B)')}</h3>
          <p className="setting-description">
            {t(
              'settings.adsb_section_description',
              'When a node becomes a likely aircraft, MeshMonitor asks the selected public ADS-B feed which aircraft is at that spot. Two lookups per flagging, then up to six re-checks as the node moves. Nothing is sent over the mesh.'
            )}
          </p>
          <div className="setting-item">
            <label className={settingsStyles.checkboxRow}>
              <input
                id="adsbMatchEnabled"
                type="checkbox"
                checked={draft.adsbMatchEnabled}
                onChange={(e) => updateField('adsbMatchEnabled', e.target.checked)}
                style={{ cursor: 'pointer' }}
              />
              <span>{t('settings.adsb_enabled_label', 'Look up likely aircraft on a public ADS-B feed')}</span>
            </label>
            <span className="setting-description">
              {t('settings.adsb_enabled_description', 'Off by default. When on, MeshMonitor sends the flagged node\'s approximate position to the feed over HTTPS. A match only confirms; no match never clears the likely-aircraft flag.')}
            </span>
          </div>
          <div className="setting-item">
            <label htmlFor="adsbFeed">
              {t('settings.adsb_feed_label', 'Feed')}
              <span className="setting-description">
                {draft.adsbFeed === 'adsb.fi'
                  ? t('settings.adsb_feed_terms_adsb_fi', 'adsb.fi: for personal, non-commercial use only.')
                  : draft.adsbFeed === 'opensky'
                    ? t('settings.adsb_feed_terms_opensky', 'OpenSky Network: non-commercial and research use only. Matches credit "Data: The OpenSky Network". No aircraft type or registration.')
                    : t('settings.adsb_feed_terms_adsb_lol', 'adsb.lol: open data under the ODbL.')}
              </span>
            </label>
            <select
              id="adsbFeed"
              value={draft.adsbFeed}
              onChange={(e) => updateField('adsbFeed', e.target.value)}
              className="setting-input"
              disabled={!draft.adsbMatchEnabled}
            >
              {ADSB_FEED_IDS.map((id) => (
                <option
                  key={id}
                  value={id}
                  // OpenSky has no anonymous mode (#5877): selectable once both credentials are filled in.
                  disabled={id === 'opensky' && !openSkyCredsSet && draft.adsbFeed !== 'opensky'}
                >
                  {id === 'opensky' && !openSkyCredsSet
                    ? t('settings.adsb_feed_opensky_needs_creds', '{{name}} (needs client ID and secret)', { name: ADSB_FEEDS[id].name })
                    : ADSB_FEEDS[id].name}
                </option>
              ))}
            </select>
            {draft.adsbFeed === 'opensky' && !openSkyCredsSet && (
              <span className="setting-description" role="alert">
                {t('settings.adsb_opensky_creds_missing', 'OpenSky Network needs both a client ID and a client secret. Saving will fail until both are set.')}
              </span>
            )}
          </div>
          <div className="setting-item">
            <label htmlFor="adsbOpenSkyClientId">
              {t('settings.adsb_opensky_client_id_label', 'OpenSky client ID')}
              <span className="setting-description">
                {t('settings.adsb_opensky_client_id_description', 'Needed only for the OpenSky Network feed. Create an API client under your OpenSky account. Stored server-side and never shown to non-admins.')}
              </span>
            </label>
            <input
              id="adsbOpenSkyClientId"
              type="text"
              value={draft.adsbOpenSkyClientId}
              onChange={(e) => updateField('adsbOpenSkyClientId', e.target.value)}
              className="setting-input"
              autoComplete="off"
              spellCheck={false}
              disabled={!draft.adsbMatchEnabled}
            />
          </div>
          <div className="setting-item">
            <label htmlFor="adsbOpenSkyClientSecret">
              {t('settings.adsb_opensky_client_secret_label', 'OpenSky client secret')}
            </label>
            <PasswordField
              id="adsbOpenSkyClientSecret"
              value={draft.adsbOpenSkyClientSecret}
              onChange={(e) => updateField('adsbOpenSkyClientSecret', e.target.value)}
              className="setting-input"
              autoComplete="off"
              spellCheck={false}
              disabled={!draft.adsbMatchEnabled}
            />
          </div>
          <div className="setting-item">
            <label htmlFor="adsbApiToken">
              {t('settings.adsb_api_key_label', 'API key (optional)')}
              <span className="setting-description">
                {t('settings.adsb_api_key_description', 'Leave empty. Kept for adsb.lol\'s announced future key; sent only when set. Stored server-side and never shown to non-admins.')}
              </span>
            </label>
            <PasswordField
              id="adsbApiToken"
              value={draft.adsbApiToken}
              onChange={(e) => updateField('adsbApiToken', e.target.value)}
              className="setting-input"
              autoComplete="off"
              spellCheck={false}
              disabled={!draft.adsbMatchEnabled}
            />
          </div>
        </div>}

        {show('settings-meshwars') && isAdmin && (
        <div id="settings-meshwars" className="settings-section">
          <MeshWarsSection baseUrl={baseUrl} />
        </div>
        )}

        {show('settings-translation') && isAdmin && (
          <TranslationConfigSection
            enabled={draft.translationEnabled}
            provider={draft.translationProvider}
            values={draft}
            defaultLanguage={draft.translationDefaultLanguage}
            defaultOutgoingLanguage={draft.translationDefaultOutgoingLanguage}
            onEnabledChange={(enabled) => updateField('translationEnabled', enabled)}
            onProviderChange={(provider) => updateField('translationProvider', provider)}
            onFieldChange={(key, value) => updateField(key, value)}
            onDefaultLanguageChange={(defaultLanguage) => updateField('translationDefaultLanguage', defaultLanguage)}
            onDefaultOutgoingLanguageChange={(defaultOutgoingLanguage) => updateField('translationDefaultOutgoingLanguage', defaultOutgoingLanguage)}
          />
        )}

        {show('settings-ai-summary') && isAdmin && mode === 'global' && <AiSummarySection />}

        {show('settings-atak-cot') && isAdmin && <div id="settings-atak-cot" className="settings-section">
          <h3>{t('settings.atak_cot_section', 'ATAK / CoT Feed')}</h3>
          <p className="setting-description">
            {t(
              'settings.atak_cot_section_description',
              'Streams mesh node positions and ATAK contacts to ATAK/WinTAK clients over a plaintext TCP Cursor-on-Target feed (add MeshMonitor as a network input in ATAK).'
            )}
          </p>
          <div className="setting-item">
            <label className={settingsStyles.checkboxRow}>
              <input
                id="cotFeedEnabled"
                type="checkbox"
                checked={draft.cotFeedEnabled}
                onChange={(e) => updateField('cotFeedEnabled', e.target.checked)}
                style={{ cursor: 'pointer' }}
              />
              <span>{t('settings.atak_cot_enabled_label', 'Enable CoT feed')}</span>
            </label>
            <span className="setting-description">
              {t(
                'settings.atak_cot_enabled_description',
                'No encryption or authentication — use only on a trusted network.'
              )}
            </span>
          </div>
          <div className="setting-item">
            <label htmlFor="cotFeedPort">
              {t('settings.atak_cot_port_label', 'Feed port')}
              <span className="setting-description">
                {t('settings.atak_cot_port_description', 'TCP port ATAK/WinTAK clients connect to. Default 8088.')}
              </span>
            </label>
            <NumberInput
              id="cotFeedPort"
              min={1}
              max={65535}
              integer
              disabled={!draft.cotFeedEnabled}
              value={draft.cotFeedPort}
              onChange={(n) => updateField('cotFeedPort', n)}
              className="setting-input"
            />
          </div>
        </div>}

        {show('settings-virtual-node-replay') && mode !== 'source' && <div id="settings-virtual-node-replay" className="settings-section">
          <h3>{t('settings.vn_replay_section', 'Virtual Node message replay')}</h3>
          <p className="setting-description">
            {t(
              'settings.vn_replay_section_description',
              'When a phone app reconnects to a Virtual Node, re-send the text messages stored while it was asleep (since its last sign of life, minus a 10-minute overlap). The app drops duplicates by packet id, so no gaps and no duplicates. No LoRa airtime — this only travels the local link to the app. Paced 50 ms apart, up to 2000 newest messages; the first connection sends the last 24 hours.'
            )}
          </p>
          <div className="setting-item">
            <label className={settingsStyles.checkboxRow}>
              <input
                id="virtualNodeReplayEnabled"
                type="checkbox"
                checked={draft.virtualNodeReplayEnabled}
                onChange={(e) => updateField('virtualNodeReplayEnabled', e.target.checked)}
                style={{ cursor: 'pointer' }}
              />
              <span>{t('settings.vn_replay_enabled_label', 'Replay missed messages on reconnect')}</span>
            </label>
            <span className="setting-description">
              {t('settings.vn_replay_enabled_description', 'Opt-in; off by default. Applies to every Meshtastic Virtual Node source. MeshCore Virtual Nodes have their own per-source switch in the source settings.')}
            </span>
          </div>
          <div className="setting-item">
            <label htmlFor="virtualNodeReplayExcludeIps">
              {t('settings.vn_replay_exclude_ips_label', 'Never replay to these IPs')}
              <span className="setting-description">
                {t('settings.vn_replay_exclude_ips_description', 'Comma-separated client IPs that never receive a replay (scripts, loggers). Localhost is always excluded. Overrides the VN_REPLAY_EXCLUDE_IPS environment variable when set.')}
              </span>
            </label>
            <input
              id="virtualNodeReplayExcludeIps"
              type="text"
              className="setting-input"
              placeholder="192.168.1.50, 10.0.0.9"
              disabled={!draft.virtualNodeReplayEnabled}
              value={draft.virtualNodeReplayExcludeIps}
              onChange={(e) => updateField('virtualNodeReplayExcludeIps', e.target.value)}
            />
          </div>
        </div>}

        {show('settings-backup') && isAdmin && <div id="settings-backup">
          <SystemBackupSection />
        </div>}

        {show('settings-channel-database') && isAdmin && <div id="settings-channel-database">
          <ChannelDatabaseSection isAdmin={isAdmin} />
        </div>}

        {show('settings-scripts') && isAdmin && <ScriptsSection baseUrl={baseUrl} canWrite={canWriteSettings} />}

        {show('settings-maintenance') && isAdmin && <DatabaseMaintenanceSection />}

        {/* Firmware update acts on the device, so it lives on Device
            Configuration (#5683 follow-up). A pointer stays here, on the old
            anchor, for a source that has that page. The legacy all-in-one
            render (no `mode`) has no such page and keeps the section. */}
        {!mode && isAdmin && firmwareOtaEnabled && (
          <FirmwareUpdateSection baseUrl={baseUrl} sectionId="settings-firmware" />
        )}
        {mode === 'source' && isAdmin && firmwareOtaEnabled && hasDeviceConfigurationPage(sourceType) && purgeSourceId && (
          <div id="settings-firmware" className="settings-section">
            <MovedSettingNote
              testId="firmware-moved"
              text={t('moved.firmware', 'Firmware update moved to Device Configuration.')}
              linkLabel={t('moved.open_device_configuration', 'Open Device Configuration')}
              to={`/source/${encodeURIComponent(purgeSourceId)}/configuration#config-firmware`}
            />
          </div>
        )}

        {show('settings-reset-ui') && <div id="settings-reset-ui" className="settings-section">
          <h3>{t('settings.reset_ui_positions')}</h3>
          <p className="setting-description">{t('settings.reset_ui_positions_description')}</p>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              // Clear all draggable UI element positions from localStorage
              localStorage.removeItem('nodesSidebarPosition');
              localStorage.removeItem('nodesSidebarSize');
              localStorage.removeItem('mapControlsPosition');
              localStorage.removeItem('draggable_position_map-legend');
              localStorage.removeItem('draggable_position_tileset-selector');
              showToast(t('settings.reset_ui_positions_success'), 'success');
            }}
          >
            {t('settings.reset_ui_positions_button')}
          </button>
        </div>}

        {show('settings-position-estimation') && canWriteSettings && (
        <div id="settings-position-estimation" className="settings-section">
          <PositionEstimationSection baseUrl={baseUrl} />
        </div>
        )}

        {show('settings-auto-enrichment') && canWriteSettings && (
        <div id="settings-auto-enrichment" className="settings-section">
          <AutoEnrichmentSection baseUrl={baseUrl} />
        </div>
        )}

        {show('settings-mesh-issues') && canWriteSettings && (
        <div id="settings-mesh-issues" className="settings-section">
          <MeshIssuesSection baseUrl={baseUrl} />
        </div>
        )}

        {show('settings-analytics') && isAdmin && (
        <div id="settings-analytics" className="settings-section">
          <h3>{t('settings.analytics')}</h3>

          <div className="setting-item">
            <p style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', margin: '0 0 1rem 0', padding: '0.75rem', backgroundColor: 'var(--bg-tertiary)', borderRadius: '4px', borderLeft: '3px solid var(--warning-border, #ffeaa7)' }}>
              {t('settings.analytics_warning')}
            </p>
          </div>

          <div className="setting-item">
            <label htmlFor="analyticsProvider">
              {t('settings.analytics_provider_label')}
              <span className="setting-description">{t('settings.analytics_provider_description')}</span>
            </label>
            <select
              id="analyticsProvider"
              value={draft.analyticsProvider}
              onChange={(e) => {
                updateField('analyticsProvider', e.target.value);
                updateField('analyticsConfig', {});
              }}
              className="setting-input"
            >
              <option value="none">{t('settings.analytics_provider_none')}</option>
              <option value="ga4">{t('settings.analytics_provider_ga4')}</option>
              <option value="cloudflare">{t('settings.analytics_provider_cloudflare')}</option>
              <option value="posthog">{t('settings.analytics_provider_posthog')}</option>
              <option value="plausible">{t('settings.analytics_provider_plausible')}</option>
              <option value="umami">{t('settings.analytics_provider_umami')}</option>
              <option value="matomo">{t('settings.analytics_provider_matomo')}</option>
              <option value="custom">{t('settings.analytics_provider_custom')}</option>
            </select>
          </div>

          {draft.analyticsProvider === 'ga4' && (
            <div className="setting-item">
              <label htmlFor="analyticsMeasurementId">
                {t('settings.analytics_measurement_id_label')}
                <span className="setting-description">{t('settings.analytics_measurement_id_description')}</span>
              </label>
              <input id="analyticsMeasurementId" type="text" value={draft.analyticsConfig.measurementId || ''} onChange={(e) => updateField('analyticsConfig', { ...draft.analyticsConfig, measurementId: e.target.value })} className="setting-input" placeholder="G-XXXXXXXXXX" />
            </div>
          )}

          {draft.analyticsProvider === 'cloudflare' && (
            <div className="setting-item">
              <label htmlFor="analyticsBeaconToken">
                {t('settings.analytics_beacon_token_label')}
                <span className="setting-description">{t('settings.analytics_beacon_token_description')}</span>
              </label>
              <input id="analyticsBeaconToken" type="text" value={draft.analyticsConfig.beaconToken || ''} onChange={(e) => updateField('analyticsConfig', { ...draft.analyticsConfig, beaconToken: e.target.value })} className="setting-input" />
            </div>
          )}

          {draft.analyticsProvider === 'posthog' && (
            <>
              <div className="setting-item">
                <label htmlFor="analyticsApiKey">
                  {t('settings.analytics_api_key_label')}
                  <span className="setting-description">{t('settings.analytics_api_key_description')}</span>
                </label>
                <input id="analyticsApiKey" type="text" value={draft.analyticsConfig.apiKey || ''} onChange={(e) => updateField('analyticsConfig', { ...draft.analyticsConfig, apiKey: e.target.value })} className="setting-input" placeholder="phc_..." />
              </div>
              <div className="setting-item">
                <label htmlFor="analyticsApiHost">
                  {t('settings.analytics_api_host_label')}
                  <span className="setting-description">{t('settings.analytics_api_host_description')}</span>
                </label>
                <input id="analyticsApiHost" type="text" value={draft.analyticsConfig.apiHost || ''} onChange={(e) => updateField('analyticsConfig', { ...draft.analyticsConfig, apiHost: e.target.value })} className="setting-input" placeholder="https://app.posthog.com" />
              </div>
            </>
          )}

          {draft.analyticsProvider === 'plausible' && (
            <div className="setting-item">
              <label htmlFor="analyticsDomain">
                {t('settings.analytics_domain_label')}
                <span className="setting-description">{t('settings.analytics_domain_description')}</span>
              </label>
              <input id="analyticsDomain" type="text" value={draft.analyticsConfig.domain || ''} onChange={(e) => updateField('analyticsConfig', { ...draft.analyticsConfig, domain: e.target.value })} className="setting-input" placeholder="example.com" />
            </div>
          )}

          {draft.analyticsProvider === 'umami' && (
            <>
              <div className="setting-item">
                <label htmlFor="analyticsWebsiteId">
                  {t('settings.analytics_website_id_label')}
                  <span className="setting-description">{t('settings.analytics_website_id_description')}</span>
                </label>
                <input id="analyticsWebsiteId" type="text" value={draft.analyticsConfig.websiteId || ''} onChange={(e) => updateField('analyticsConfig', { ...draft.analyticsConfig, websiteId: e.target.value })} className="setting-input" />
              </div>
              <div className="setting-item">
                <label htmlFor="analyticsScriptUrl">
                  {t('settings.analytics_script_url_label')}
                  <span className="setting-description">{t('settings.analytics_script_url_description')}</span>
                </label>
                <input id="analyticsScriptUrl" type="text" value={draft.analyticsConfig.scriptUrl || ''} onChange={(e) => updateField('analyticsConfig', { ...draft.analyticsConfig, scriptUrl: e.target.value })} className="setting-input" placeholder="https://analytics.example.com/script.js" />
              </div>
            </>
          )}

          {draft.analyticsProvider === 'matomo' && (
            <>
              <div className="setting-item">
                <label htmlFor="analyticsSiteUrl">
                  {t('settings.analytics_site_url_label')}
                  <span className="setting-description">{t('settings.analytics_site_url_description')}</span>
                </label>
                <input id="analyticsSiteUrl" type="text" value={draft.analyticsConfig.siteUrl || ''} onChange={(e) => updateField('analyticsConfig', { ...draft.analyticsConfig, siteUrl: e.target.value })} className="setting-input" placeholder="https://matomo.example.com" />
              </div>
              <div className="setting-item">
                <label htmlFor="analyticsSiteId">
                  {t('settings.analytics_site_id_label')}
                  <span className="setting-description">{t('settings.analytics_site_id_description')}</span>
                </label>
                <input id="analyticsSiteId" type="text" value={draft.analyticsConfig.siteId || ''} onChange={(e) => updateField('analyticsConfig', { ...draft.analyticsConfig, siteId: e.target.value })} className="setting-input" placeholder="1" />
              </div>
            </>
          )}

          {draft.analyticsProvider === 'custom' && (
            <div className="setting-item">
              <label htmlFor="analyticsCustomScript">
                {t('settings.analytics_custom_script_label')}
                <span className="setting-description">{t('settings.analytics_custom_script_description')}</span>
              </label>
              <textarea id="analyticsCustomScript" value={draft.analyticsConfig.script || ''} onChange={(e) => updateField('analyticsConfig', { ...draft.analyticsConfig, script: e.target.value })} className="setting-input" rows={6} style={{ fontFamily: 'monospace', fontSize: '0.85rem' }} placeholder='<script src="https://..."></script>' />
            </div>
          )}

          {draft.analyticsProvider === 'custom' && (
            <div className="setting-item">
              <label htmlFor="analyticsCustomCspDomains">
                {t('settings.analytics_custom_csp_label')}
                <span className="setting-description">{t('settings.analytics_custom_csp_description')}</span>
              </label>
              <input type="text" id="analyticsCustomCspDomains" value={draft.analyticsConfig.cspDomains || ''} onChange={(e) => updateField('analyticsConfig', { ...draft.analyticsConfig, cspDomains: e.target.value })} className="setting-input" placeholder="https://analytics.example.com https://cdn.example.com" />
            </div>
          )}
        </div>
        )}

        {show('settings-management') && <div id="settings-management" className="settings-section">
          <h3>{t('settings.settings_management')}</h3>
          <p className="setting-description">{t('settings.settings_management_description')}</p>
          <div className="settings-buttons">
            <button
              className="reset-button"
              onClick={handleReset}
              disabled={isSaving}
            >
              {t('settings.reset_defaults')}
            </button>
          </div>
        </div>}

        {show('settings-danger') && <div id="settings-danger" className="settings-section danger-zone">
          <h3><UiIcon name="alert" /> {t('settings.danger_zone')}</h3>
          <p className="danger-zone-description">{t('settings.danger_zone_description')}</p>

          <div className="danger-action">
            <div className="danger-action-info">
              <h4>{t('settings.erase_nodes_title')}</h4>
              <p>{t(purgeSourceId ? 'settings.erase_nodes_description_source' : 'settings.erase_nodes_description')}</p>
            </div>
            <button
              className="danger-button"
              onClick={handlePurgeNodes}
            >
              {t('settings.erase_nodes_button')}
            </button>
          </div>

          <TelemetryDataActions
            sourceId={purgeSourceId}
            sources={availableSources.map(src => ({ id: src.id, name: src.name }))}
          />

          <div className="danger-action">
            <div className="danger-action-info">
              <h4>{t('settings.purge_messages_title')}</h4>
              <p>{t('settings.purge_messages_description')}</p>
            </div>
            <button
              className="danger-button"
              onClick={handlePurgeMessages}
            >
              {t('settings.purge_messages_button')}
            </button>
          </div>

          <div className="danger-action">
            <div className="danger-action-info">
              <h4>{t('settings.reset_traceroutes_title')}</h4>
              <p>{t('settings.reset_traceroutes_description')}</p>
            </div>
            <button
              className="danger-button"
              onClick={handlePurgeTraceroutes}
            >
              {t('settings.reset_traceroutes_button')}
            </button>
          </div>

          {mode === 'source' && isAdmin && (
            <MovedSettingNote
              testId="restart-moved"
              text={t('moved.restart', 'Restart and shutdown moved to Global Settings.')}
              linkLabel={t('moved.open_global_settings', 'Open Global Settings')}
              to={`${GLOBAL_SETTINGS_PATH}#settings-system`}
            />
          )}
        </div>}

        {show('settings-system') && isAdmin && <SystemRestartSection />}
      </div>
      </div>
    </div>
    </NumberInputScope>
  );
};

export default SettingsTab;
