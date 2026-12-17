import React, { createContext, useContext, useState, useCallback, useRef, ReactNode } from 'react';
import api from '../services/api';
import { type TemperatureUnit } from '../utils/temperature';
import { type SortField, type SortDirection } from '../types/ui';
import { type SortOption as DashboardSortOption } from '../components/Dashboard/types';
import { logger } from '../utils/logger';
import {
  OPTIONAL_THEME_COLORS,
  themeColorKeyToCssVar,
  migrateLegacyThemeDefinition,
} from '../utils/themeValidation';
import { useCsrf } from './CsrfContext';
import { DEFAULT_TILESET_ID, type TilesetId, type CustomTileset } from '../config/tilesets';
import { type OverlayScheme, getSchemeForTileset, getOverlayColors, type OverlayColors } from '../config/overlayColors';
import i18n from '../config/i18n';
import { type TapbackEmoji, DEFAULT_TAPBACK_EMOJIS } from '../components/EmojiPickerModal/EmojiPickerModal.js';
import { DEFAULT_TARGET_ZOOM, DEFAULT_ZOOM_GATE_THRESHOLD } from '../utils/mapZoomAnimation';
import { setDiscardInvalidPositionsDisplay } from '../utils/positionDisplayConfig';
import { type NodeListStyle } from '../utils/nodeColor';
import { IconStyleProvider, type IconStyle } from './IconStyleContext';
import {
  pickSetting,
  TEMPERATURE_UNITS,
  DISTANCE_UNITS,
  POSITION_HISTORY_LINE_STYLES,
  TIME_FORMATS,
  DATE_FORMATS,
  MAP_PIN_STYLES,
  MAP_PIN_COLOR_MODES,
  NODE_LIST_STYLES,
  ICON_STYLES,
  NODE_HOPS_CALCULATIONS,
  DASHBOARD_SORT_OPTIONS,
  SORT_FIELDS,
  SORT_DIRECTIONS,
} from './settingsEnums';
import { useSource } from './SourceContext';
import { AuthContext } from './authContextObject';
import {
  NODE_DISPLAY_STRING_DEFAULTS,
  NODE_DETAILS_MAX_AGE_HOURS_RANGE,
  parseNodeDetailsMaxAgeHours,
  parseNodeDisplayNumber,
  parseNodeDisplayBoolean,
} from '../constants/nodeDisplayDefaults';
import {
  readNodeDisplayLocal,
  writeNodeDisplayLocal,
  purgeLegacyNodeDisplayLocal,
} from '../utils/nodeDisplayStorage';
import type { MapStyle } from '../server/services/mapStyleService.js';
import { isMeshCoreMqttFedSourceType } from '../utils/meshcoreSourceTypes.js';
import { clampTelemetryRetentionDays, TELEMETRY_RETENTION_DAYS_KEY } from '../utils/telemetryRangePresets.js';

// #4412 Phase 3 (WP2): one-time purge of the legacy un-namespaced Node
// Display localStorage keys, so a stale global value from before the
// per-source split can never resurface under any source. Idempotent; module
// scope means it runs once per page load rather than once per provider
// mount (SettingsProvider mounts at up to 8 places).
purgeLegacyNodeDisplayLocal();

export type { IconStyle } from './IconStyleContext';

/** A per-channel mute rule. muteUntil = null means indefinite. */
export interface MutedChannel {
  channelId: number;
  muteUntil: number | null;
  /** #6490: MeshCore mention alerts still get through. */
  allowMentions?: boolean;
}

/** A per-DM mute rule keyed by remote node UUID. muteUntil = null means indefinite. */
export interface MutedDM {
  nodeUuid: string;
  muteUntil: number | null;
  /** #6490: MeshCore mention alerts still get through (rooms). */
  allowMentions?: boolean;
}

export type DistanceUnit = 'km' | 'mi';
export type PositionHistoryLineStyle = 'linear' | 'spline';
export type TimeFormat = '12' | '24';
export type DateFormat = 'MM/DD/YYYY' | 'DD/MM/YYYY' | 'YYYY-MM-DD';
export type MapPinStyle = 'meshmonitor' | 'official';

/**
 * What a map pin's colour MEANS (#5018).
 *
 * Pin shape and pin colour used to be the same choice: the official circle
 * always took the per-node identity colour (#4880), the teardrop always took
 * the hop-count colour. Anyone who wanted the official look lost hop distance
 * at a glance, which is what this separates.
 *
 * - 'node' — per-node identity colour, the Meshtastic app algorithm.
 * - 'hops' — hop distance, the colour the teardrop pin has always used.
 *
 * Only meaningful for the 'official' pin style; the teardrop is hop-coloured
 * by construction.
 */
export type MapPinColorMode = 'node' | 'hops';
export type NodeHopsCalculation = 'nodeinfo' | 'traceroute' | 'messages';
export type AppearanceMode = 'system' | 'dark' | 'light';
export type ActiveAppearanceMode = 'dark' | 'light';

// Built-in theme types
export type BuiltInTheme =
  | 'mocha' | 'macchiato' | 'frappe' | 'latte'
  | 'nord' | 'dracula'
  | 'solarized-dark' | 'solarized-light'
  | 'gruvbox-dark' | 'gruvbox-light'
  | 'high-contrast-dark' | 'high-contrast-light'
  | 'protanopia' | 'deuteranopia' | 'tritanopia';

// Theme can be a built-in theme or a custom theme slug
export type Theme = BuiltInTheme | string;

interface ThemePreferences {
  appearanceMode: AppearanceMode;
  darkTheme: Theme;
  lightTheme: Theme;
  effectiveTheme: Theme;
}

interface MapTilesetPreferences {
  light: TilesetId;
  dark: TilesetId;
}

/**
 * Dark-mode basemap default when a Carto API key IS configured. Carto's dark
 * raster is the nicest dark basemap we have, so a keyed deployment keeps it.
 */
export const DEFAULT_DARK_TILESET_ID: TilesetId = 'cartoDark';

/**
 * Dark-mode basemap default when NO Carto API key is configured (#5015).
 *
 * Carto retired its free keyless rasters, so an unkeyed request to
 * `basemaps.cartocdn.com/dark_all` comes back as a valid HTTP 200 PNG with
 * "API KEY REQUIRED" painted diagonally across it. Nothing downstream can
 * detect that — it is a successful image load by every measure available to
 * the browser — so the only fix is to not pick Carto in the first place.
 *
 * Esri's Dark Gray Canvas is keyless, on a host we already use, and actually
 * dark, which OSM (the issue's original suggestion) is not; a dark-mode user
 * handed a bright basemap is arguably worse off than one looking at a
 * watermark.
 */
export const KEYLESS_DARK_TILESET_ID: TilesetId = 'esriDarkGray';

// Custom theme definition from the API
export interface CustomTheme {
  id: number;
  name: string;
  slug: string;
  definition: string; // JSON string of color variables
  is_builtin: number;
  created_by?: number;
  created_at: number;
  updated_at: number;
}

interface SettingsContextType {
  maxNodeAgeHours: number;
  nodeDetailsMaxAgeHours: number;
  inactiveNodeThresholdHours: number;
  inactiveNodeCheckIntervalMinutes: number;
  inactiveNodeCooldownHours: number;
  tracerouteIntervalMinutes: number;
  remoteLocalStatsIntervalMinutes: number;
  temperatureUnit: TemperatureUnit;
  distanceUnit: DistanceUnit;
  positionHistoryLineStyle: PositionHistoryLineStyle;
  telemetryVisualizationHours: number;
  favoriteTelemetryStorageDays: number;
  /** Days the server keeps non-favorited telemetry (#6829). Global. */
  telemetryRetentionDays: number;
  preferredSortField: SortField;
  preferredSortDirection: SortDirection;
  preferredDashboardSortOption: DashboardSortOption;
  timeFormat: TimeFormat;
  dateFormat: DateFormat;
  mapTileset: TilesetId;
  mapTilesetLight: TilesetId;
  mapTilesetDark: TilesetId;
  /** Deployment-wide Carto basemap API key (#4934), or null when unset. Loaded
   *  from the server settings and applied to Carto tile URLs. Read-only here —
   *  admins set it via SettingsTab / the settings API, not through this context. */
  cartoApiKey: string | null;
  activeMapTilesetMode: ActiveAppearanceMode;
  overlayScheme: OverlayScheme;
  overlayColors: OverlayColors;
  mapPinStyle: MapPinStyle;
  mapPinColorMode: MapPinColorMode;
  nodeListStyle: NodeListStyle;
  iconStyle: IconStyle;
  neighborInfoMinZoom: number;
  defaultMapCenterLat: number | null;
  defaultMapCenterLon: number | null;
  defaultMapCenterZoom: number | null;
  /** Target zoom when centering on a single node — MapCenterController
   *  clamps to `Math.max(currentZoom, mapCenterTargetZoom)`, so this only
   *  ever zooms IN, never forces a zoom-out (issue #4046 item 2). Also feeds
   *  the zoom-gated spiderfier's below-threshold click flow (item 4). */
  mapCenterTargetZoom: number;
  /** Zoom level below which a click on a CROWDED marker zooms in first instead
   *  of opening the popup (issue #4046 item 4, made configurable in #4551).
   *  `0` disables the gate entirely, so every click opens its popup at any
   *  zoom. Isolated markers are never gated regardless of this value — see
   *  `useMarkerSpiderfier`'s `isMarkerGated`. */
  mapZoomGateThreshold: number;
  /** Issue #5404: whether overlapping map markers collapse into numbered
   *  cluster bubbles below `mapZoomGateThreshold`. Independent of the click
   *  zoom gate / spiderfy, which keeps reading `mapZoomGateThreshold` either
   *  way. Defaults to `true` (the #5284 behavior). */
  mapClusteringEnabled: boolean;
  defaultLandingPage: string;
  theme: Theme;
  appearanceMode: AppearanceMode;
  darkTheme: Theme;
  lightTheme: Theme;
  language: string;
  customThemes: CustomTheme[];
  customTilesets: CustomTileset[];
  isLoadingThemes: boolean;
  /** MapLibre style JSON manifest (issue #4348) — lifted out of NodesTab-local
   *  state so both NodesTab and DashboardMap can render the same active style. */
  mapStyles: MapStyle[];
  activeStyleId: string | null;
  activeStyleJson: Record<string, unknown> | null;
  setActiveMapStyleId: (id: string | null) => Promise<void>;
  loadMapStyles: () => Promise<void>;
  solarMonitoringEnabled: boolean;
  enableAudioNotifications: boolean;
  /** Global toggle: fetch & render OpenGraph link preview cards for URLs in messages. */
  linkPreviewsEnabled: boolean;
  /** Global Map toggle (default true): discard Null Island (0,0) fixes on ingest. */
  discardInvalidPositions: boolean;
  /** Global privacy toggle (issue #4202, default false): emit X-Robots-Tag: noindex, nofollow + disallow-all /robots.txt. */
  noIndexEnabled: boolean;
  /**
   * Global opt-in (issue #3979, default false): auto-retry an AUTOMATED MeshCore
   * channel send once, 30s later, when zero repeaters were heard. Automated
   * senders only; never user-initiated sends. Distinct from the DM ack-retry.
   */
  meshcoreChannelRetryEnabled: boolean;
  nodeDimmingEnabled: boolean;
  nodeDimmingStartHours: number;
  nodeDimmingMinOpacity: number;
  nodeHopsCalculation: NodeHopsCalculation;
  /** Stored form (#4412 Phase 3): true hides incomplete nodes. */
  hideIncompleteNodes: boolean;
  /** Derived `!hideIncompleteNodes`, read-only — moved here from UIContext (#4412 Phase 3). */
  showIncompleteNodes: boolean;
  tapbackEmojis: TapbackEmoji[];
  temporaryTileset: TilesetId | null;
  setTemporaryTileset: (tilesetId: TilesetId | null) => void;
  isLoading: boolean;
  setMaxNodeAgeHours: (hours: number) => void;
  setNodeDetailsMaxAgeHours: (hours: number) => void;
  setInactiveNodeThresholdHours: (hours: number) => void;
  setInactiveNodeCheckIntervalMinutes: (minutes: number) => void;
  setInactiveNodeCooldownHours: (hours: number) => void;
  setTracerouteIntervalMinutes: (minutes: number) => void;
  setRemoteLocalStatsIntervalMinutes: (minutes: number) => void;
  setTemperatureUnit: (unit: TemperatureUnit) => void;
  setDistanceUnit: (unit: DistanceUnit) => void;
  setPositionHistoryLineStyle: (style: PositionHistoryLineStyle) => void;
  setTelemetryVisualizationHours: (hours: number) => void;
  setFavoriteTelemetryStorageDays: (days: number) => void;
  setTelemetryRetentionDays: (days: number) => void;
  setPreferredSortField: (field: SortField) => void;
  setPreferredSortDirection: (direction: SortDirection) => void;
  setPreferredDashboardSortOption: (option: DashboardSortOption) => void;
  setTimeFormat: (format: TimeFormat) => void;
  setDateFormat: (format: DateFormat) => void;
  setMapTileset: (tilesetId: TilesetId) => void;
  setMapTilesets: (light: TilesetId, dark: TilesetId) => void;
  setMapPinStyle: (style: MapPinStyle) => void;
  setMapPinColorMode: (mode: MapPinColorMode) => void;
  setNodeListStyle: (style: NodeListStyle) => void;
  setIconStyle: (style: IconStyle) => void;
  setNeighborInfoMinZoom: (zoom: number) => void;
  setDefaultMapCenterLat: (lat: number | null) => void;
  setDefaultMapCenterLon: (lon: number | null) => void;
  setDefaultMapCenterZoom: (zoom: number | null) => void;
  setMapCenterTargetZoom: (zoom: number) => void;
  setMapZoomGateThreshold: (zoom: number) => void;
  setMapClusteringEnabled: (enabled: boolean) => void;
  setDefaultLandingPage: (value: string) => void;
  setTheme: (theme: Theme) => void;
  setAppearanceMode: (mode: AppearanceMode) => void;
  setDarkTheme: (theme: Theme) => void;
  setLightTheme: (theme: Theme) => void;
  setLanguage: (language: string) => void;
  loadCustomThemes: () => Promise<void>;
  addCustomTileset: (tileset: Omit<CustomTileset, 'id' | 'createdAt' | 'updatedAt'>) => Promise<void>;
  updateCustomTileset: (id: string, updates: Partial<Omit<CustomTileset, 'id' | 'createdAt' | 'updatedAt'>>) => Promise<void>;
  deleteCustomTileset: (id: string) => Promise<void>;
  setSolarMonitoringEnabled: (enabled: boolean) => void;
  setEnableAudioNotifications: (enabled: boolean) => void;
  setLinkPreviewsEnabled: (enabled: boolean) => void;
  setDiscardInvalidPositions: (enabled: boolean) => void;
  setNoIndexEnabled: (enabled: boolean) => void;
  setMeshcoreChannelRetryEnabled: (enabled: boolean) => void;
  mutedChannels: MutedChannel[];
  mutedDMs: MutedDM[];
  muteChannel: (channelId: number, muteUntil: number | null, allowMentions?: boolean) => Promise<void>;
  unmuteChannel: (channelId: number) => Promise<void>;
  muteDM: (nodeUuid: string, muteUntil: number | null, allowMentions?: boolean) => Promise<void>;
  unmuteDM: (nodeUuid: string) => Promise<void>;
  isChannelMuted: (channelId: number) => boolean;
  isDMMuted: (nodeUuid: string) => boolean;
  setNodeDimmingEnabled: (enabled: boolean) => void;
  setNodeDimmingStartHours: (hours: number) => void;
  setNodeDimmingMinOpacity: (opacity: number) => void;
  setNodeHopsCalculation: (calculation: NodeHopsCalculation) => void;
  setHideIncompleteNodes: (hide: boolean) => void;
  setTapbackEmojis: (emojis: TapbackEmoji[]) => Promise<void>;
}

const SettingsContext = createContext<SettingsContextType | undefined>(undefined);

interface SettingsProviderProps {
  children: ReactNode;
  baseUrl?: string;
}

// Detect BASE_URL from window.location when caller doesn't supply one.
// Mirrors detectBaseUrl() in App.tsx / DashboardPage so providers mounted by
// pages that don't thread baseUrl through (GlobalSettingsPage, ReportsPage,
// MapAnalysisPage, PacketMonitorPage, DashboardPage) still POST to the
// correct /<base>/api/... path.
const detectBaseUrlFromLocation = (): string => {
  if (typeof window === 'undefined') return '';
  const pathname = window.location.pathname;
  const pathParts = pathname.split('/').filter(Boolean);
  if (pathParts.length === 0) return '';
  const appRoutes = ['nodes', 'channels', 'messages', 'settings', 'info', 'dashboard', 'source', 'unified', 'analysis', 'reports', 'users', 'packet-monitor'];
  const baseSegments: string[] = [];
  for (const segment of pathParts) {
    if (appRoutes.includes(segment.toLowerCase())) break;
    baseSegments.push(segment);
  }
  return baseSegments.length > 0 ? '/' + baseSegments.join('/') : '';
};

const DEFAULT_DARK_THEME: Theme = 'mocha';
const DEFAULT_LIGHT_THEME: Theme = 'latte';
const BUILT_IN_THEMES: BuiltInTheme[] = [
  'mocha', 'macchiato', 'frappe', 'latte',
  'nord', 'dracula',
  'solarized-dark', 'solarized-light',
  'gruvbox-dark', 'gruvbox-light',
  'high-contrast-dark', 'high-contrast-light',
  'protanopia', 'deuteranopia', 'tritanopia'
];

const isAppearanceMode = (value: string | null): value is AppearanceMode => (
  value === 'system' || value === 'dark' || value === 'light'
);

const prefersDarkMode = (): boolean => {
  if (typeof window === 'undefined' || !window.matchMedia) return true;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
};

const getEffectiveTheme = (mode: AppearanceMode, darkTheme: Theme, lightTheme: Theme, systemIsDark: boolean): Theme => {
  if (mode === 'dark') return darkTheme;
  if (mode === 'light') return lightTheme;
  return systemIsDark ? darkTheme : lightTheme;
};

// eslint-disable-next-line react-refresh/only-export-components -- #4096 pure helper exported for focused tests
export const getEffectiveTileset = (
  mode: AppearanceMode,
  darkTileset: TilesetId,
  lightTileset: TilesetId,
  systemIsDark: boolean,
): TilesetId => {
  if (mode === 'dark') return darkTileset;
  if (mode === 'light') return lightTileset;
  return systemIsDark ? darkTileset : lightTileset;
};

// eslint-disable-next-line react-refresh/only-export-components -- #4096 pure helper exported for focused tests
export const getActiveAppearanceMode = (
  mode: AppearanceMode,
  systemIsDark: boolean,
): ActiveAppearanceMode => (
  mode === 'dark' || (mode === 'system' && systemIsDark) ? 'dark' : 'light'
);

/**
 * Has anyone actually CHOSEN a dark basemap, as opposed to inheriting a
 * default? (#5015)
 *
 * Shared by the localStorage path and the /api/settings path, which is the
 * point: they previously each derived this by hand and disagreed. The server
 * path used a bare `Boolean(settings.mapTileset)`, so a stored legacy
 * `mapTileset: 'osm'` — the DEFAULT, chosen by nobody — counted as a
 * deliberate dark choice, suppressed the keyless resolver, and let `cartoDark`
 * through anyway. That is the same mistake as the original bug (treating a
 * default as a decision), one layer down.
 *
 * A legacy single-tileset value only implies a dark choice when it is
 * something other than DEFAULT_TILESET_ID, matching `resolveLegacyMapTilesets`,
 * which only substitutes a dark default in exactly that case.
 */
// eslint-disable-next-line react-refresh/only-export-components -- #4096 pure helper exported for focused tests
export const wasDarkTilesetChosen = (
  storedDark: string | null | undefined,
  legacyTileset: string | null | undefined,
): boolean => {
  if (storedDark) return true;
  return Boolean(legacyTileset) && legacyTileset !== DEFAULT_TILESET_ID;
};

/**
 * Pick the dark-mode default for the Carto key we actually have (#5015).
 * Pure; exported for focused tests.
 *
 * Note this decides a DEFAULT only. An explicit user selection of `cartoDark`
 * is never rewritten by this — the user may be mid-way through pasting a key,
 * and silently swapping their basemap out from under them would make the
 * tileset picker lie about what is on screen. The unkeyed-Carto warning in the
 * picker covers that case instead.
 */
// eslint-disable-next-line react-refresh/only-export-components -- #4096 pure helper exported for focused tests
export const resolveDefaultDarkTileset = (cartoApiKey: string | null | undefined): TilesetId =>
  (cartoApiKey && cartoApiKey.length > 0) ? DEFAULT_DARK_TILESET_ID : KEYLESS_DARK_TILESET_ID;

// eslint-disable-next-line react-refresh/only-export-components -- #4096 pure helper exported for focused tests
export const resolveLegacyMapTilesets = (legacyTileset: string | null | undefined): MapTilesetPreferences => {
  if (!legacyTileset || legacyTileset === DEFAULT_TILESET_ID) {
    return { light: DEFAULT_TILESET_ID, dark: DEFAULT_DARK_TILESET_ID };
  }
  return { light: legacyTileset, dark: legacyTileset };
};

const getInitialMapTilesets = (): MapTilesetPreferences & { darkIsDefault: boolean } => {
  const storedDark = localStorage.getItem('mapTilesetDark');
  const storedLegacy = localStorage.getItem('mapTileset');
  const legacy = resolveLegacyMapTilesets(storedLegacy);
  const light = localStorage.getItem('mapTilesetLight') || legacy.light;
  const dark = storedDark || legacy.dark;

  // #5015: "defaulted" means nothing has ever chosen a dark basemap — no
  // explicit `mapTilesetDark`, and no legacy `mapTileset` that would have
  // implied one. We cannot resolve the right default yet, because it depends
  // on the Carto key, which only arrives with the /api/settings response.
  const darkIsDefault = !wasDarkTilesetChosen(storedDark, storedLegacy);

  localStorage.setItem('mapTilesetLight', light);
  // Deliberately NOT persisting a merely-defaulted dark. Writing it here is
  // what made this bug sticky: the very first render of a fresh install would
  // stamp `cartoDark` into localStorage, and every later load would then read
  // it back as a deliberate user choice that must be respected.
  if (!darkIsDefault) localStorage.setItem('mapTilesetDark', dark);

  return { light, dark, darkIsDefault };
};

const getInitialThemePreferences = (): ThemePreferences => {
  const storedMode = localStorage.getItem('appearanceMode');
  const storedDarkTheme = localStorage.getItem('darkTheme');
  const storedLightTheme = localStorage.getItem('lightTheme');
  const legacyTheme = localStorage.getItem('theme');

  const hasNewPreferences = isAppearanceMode(storedMode) || storedDarkTheme || storedLightTheme;
  const darkTheme = storedDarkTheme || (hasNewPreferences ? DEFAULT_DARK_THEME : legacyTheme || DEFAULT_DARK_THEME);
  const lightTheme = storedLightTheme || (hasNewPreferences ? DEFAULT_LIGHT_THEME : legacyTheme && legacyTheme !== DEFAULT_DARK_THEME ? legacyTheme : DEFAULT_LIGHT_THEME);
  const appearanceMode = isAppearanceMode(storedMode)
    ? storedMode
    : legacyTheme && legacyTheme !== DEFAULT_DARK_THEME
      ? 'dark'
      : 'system';
  const effectiveTheme = getEffectiveTheme(appearanceMode, darkTheme, lightTheme, prefersDarkMode());

  localStorage.setItem('appearanceMode', appearanceMode);
  localStorage.setItem('darkTheme', darkTheme);
  localStorage.setItem('lightTheme', lightTheme);
  localStorage.setItem('theme', effectiveTheme);

  return { appearanceMode, darkTheme, lightTheme, effectiveTheme };
};

export const SettingsProvider: React.FC<SettingsProviderProps> = ({ children, baseUrl: baseUrlProp }) => {
  const baseUrl = baseUrlProp ?? detectBaseUrlFromLocation();
  const { getToken: getCsrfToken } = useCsrf();
  // #4412 Phase 3 (D1): source-aware, not source-keyed — copies the
  // AutomationContext precedent. `sourceId` is null outside a SourceProvider
  // (7 of 8 mount sites are the single-source case).
  const { sourceId, sourceType } = useSource();
  const [isLoading, setIsLoading] = useState(true);
  const [initialThemePreferences] = useState<ThemePreferences>(() => getInitialThemePreferences());
  const [initialMapTilesets] = useState<MapTilesetPreferences & { darkIsDefault: boolean }>(
    () => getInitialMapTilesets(),
  );
  // #5015: true while no one has chosen a dark basemap, so the /api/settings
  // handler below may still resolve the default against the Carto key. Cleared
  // the moment a stored or user-set value appears. A ref, not state — flipping
  // it must not itself trigger a render.
  const darkTilesetIsDefaultRef = useRef(initialMapTilesets.darkIsDefault);
  const [systemIsDark, setSystemIsDark] = useState<boolean>(() => prefersDarkMode());

  // The ten Node Display keys (#4412 Phase 3) read through the namespaced
  // `nodeDisplay:{sourceId}:{key}` mirror — never the bare legacy keys — and
  // fall through to the hardcoded defaults when unset or sourceId is null
  // (no runtime global fallback). `localStatsIntervalMinutes` is the one key
  // of the ten with no SettingsContext state: it lives entirely in
  // SettingsTab's draft (WP4).
  //
  // These `useState(() => readNodeDisplayLocal(sourceId, key))` initializers
  // are lazy — they run exactly once per SettingsProvider instance, on that
  // instance's first render, and never again. For the primary app they are
  // only correct because `src/main.tsx` mounts `<App key={sourceId} />`
  // (inside `SourceApp()`): changing sourceId changes the `key`, which forces
  // React to unmount the old provider tree and mount a fresh one, so each
  // instance's lazy initializer only ever sees the sourceId it was born
  // with. If that `key` prop were ever removed or altered, a source switch
  // would leave this component instance's state holding the PREVIOUS
  // source's values until the re-seed effect below (deps `[baseUrl,
  // sourceId]`, #4412 Phase 3 / D1) catches up on the next render — that
  // effect is what actually keeps the other SettingsProvider mount sites
  // (DashboardPage, ReportsPage, MapAnalysisPage, etc. — the ones that don't
  // sit behind an `App key={sourceId}` remount boundary) correct today.
  // See SettingsContext.test.tsx's "picks up source B's locally-mirrored
  // values on a fresh mount" test, which pins this via an explicit
  // unmount+remount rather than the D1 effect.
  const [maxNodeAgeHours, setMaxNodeAgeHoursState] = useState<number>(() =>
    parseNodeDisplayNumber('maxNodeAgeHours', readNodeDisplayLocal(sourceId, 'maxNodeAgeHours')),
  );

  const [nodeDetailsMaxAgeHoursRaw, setNodeDetailsMaxAgeHoursRaw] = useState<number | null>(() => {
    const raw = readNodeDisplayLocal(sourceId, 'nodeDetailsMaxAgeHours');
    if (raw === null || raw === '') return null;
    const n = Number(raw);
    const R = NODE_DETAILS_MAX_AGE_HOURS_RANGE;
    return Number.isFinite(n) && n >= R.min && n <= R.max ? Math.trunc(n) : null;
  });
  const nodeDetailsMaxAgeHours = nodeDetailsMaxAgeHoursRaw ?? maxNodeAgeHours;

  const [inactiveNodeThresholdHours, setInactiveNodeThresholdHoursState] = useState<number>(() =>
    parseNodeDisplayNumber('inactiveNodeThresholdHours', readNodeDisplayLocal(sourceId, 'inactiveNodeThresholdHours')),
  );

  const [inactiveNodeCheckIntervalMinutes, setInactiveNodeCheckIntervalMinutesState] = useState<number>(() =>
    parseNodeDisplayNumber('inactiveNodeCheckIntervalMinutes', readNodeDisplayLocal(sourceId, 'inactiveNodeCheckIntervalMinutes')),
  );

  const [inactiveNodeCooldownHours, setInactiveNodeCooldownHoursState] = useState<number>(() =>
    parseNodeDisplayNumber('inactiveNodeCooldownHours', readNodeDisplayLocal(sourceId, 'inactiveNodeCooldownHours')),
  );

  const [tracerouteIntervalMinutes, setTracerouteIntervalMinutesState] = useState<number>(() => {
    const saved = localStorage.getItem('tracerouteIntervalMinutes');
    return saved ? parseInt(saved) : 0;
  });

  const [remoteLocalStatsIntervalMinutes, setRemoteLocalStatsIntervalMinutesState] = useState<number>(() => {
    const saved = localStorage.getItem('remoteLocalStatsIntervalMinutes');
    return saved ? parseInt(saved) : 0;
  });

  const [temperatureUnit, setTemperatureUnitState] = useState<TemperatureUnit>(() => {
    const saved = localStorage.getItem('temperatureUnit');
    return pickSetting(saved, TEMPERATURE_UNITS) ?? 'C';
  });

  const [distanceUnit, setDistanceUnitState] = useState<DistanceUnit>(() => {
    const saved = localStorage.getItem('distanceUnit');
    return pickSetting(saved, DISTANCE_UNITS) ?? 'km';
  });

  const [positionHistoryLineStyle, setPositionHistoryLineStyleState] = useState<PositionHistoryLineStyle>(() => {
    const saved = localStorage.getItem('positionHistoryLineStyle');
    return pickSetting(saved, POSITION_HISTORY_LINE_STYLES) ?? 'spline';
  });

  const [telemetryVisualizationHours, setTelemetryVisualizationHoursState] = useState<number>(() => {
    const saved = localStorage.getItem('telemetryVisualizationHours');
    return saved ? parseInt(saved) : 24;
  });

  const [favoriteTelemetryStorageDays, setFavoriteTelemetryStorageDaysState] = useState<number>(() => {
    const saved = localStorage.getItem('favoriteTelemetryStorageDays');
    return saved ? parseInt(saved) : 7;
  });

  const [telemetryRetentionDays, setTelemetryRetentionDaysState] = useState<number>(() =>
    clampTelemetryRetentionDays(localStorage.getItem(TELEMETRY_RETENTION_DAYS_KEY)),
  );

  const [preferredSortField, setPreferredSortFieldState] = useState<SortField>(() => {
    const saved = localStorage.getItem('preferredSortField');
    // Was a bare cast — the only setting unchecked on BOTH paths.
    return pickSetting(saved, SORT_FIELDS) ?? 'longName';
  });

  const [preferredSortDirection, setPreferredSortDirectionState] = useState<SortDirection>(() => {
    const saved = localStorage.getItem('preferredSortDirection');
    return pickSetting(saved, SORT_DIRECTIONS) ?? 'asc';
  });

  const [preferredDashboardSortOption, setPreferredDashboardSortOptionState] = useState<DashboardSortOption>(() => {
    const saved = localStorage.getItem('preferredDashboardSortOption');
    return pickSetting(saved, DASHBOARD_SORT_OPTIONS) ?? 'custom';
  });

  const [timeFormat, setTimeFormatState] = useState<TimeFormat>(() => {
    const saved = localStorage.getItem('timeFormat');
    return pickSetting(saved, TIME_FORMATS) ?? '24';
  });

  const [dateFormat, setDateFormatState] = useState<DateFormat>(() => {
    const saved = localStorage.getItem('dateFormat');
    return pickSetting(saved, DATE_FORMATS) ?? 'MM/DD/YYYY';
  });

  const [mapTilesetLight, setMapTilesetLightState] = useState<TilesetId>(initialMapTilesets.light);
  const [mapTilesetDark, setMapTilesetDarkState] = useState<TilesetId>(initialMapTilesets.dark);
  // Server-global Carto API key (#4934). Not a per-user pref, so no localStorage
  // seed — it is populated from the server settings response on load.
  const [cartoApiKey, setCartoApiKeyState] = useState<string | null>(null);

  const [mapPinStyle, setMapPinStyleState] = useState<MapPinStyle>(() => {
    const saved = localStorage.getItem('mapPinStyle');
    return pickSetting(saved, MAP_PIN_STYLES) ?? 'meshmonitor';
  });

  // Defaults to 'node' so nothing changes for anyone until they ask for it.
  const [mapPinColorMode, setMapPinColorModeState] = useState<MapPinColorMode>(() => {
    const saved = localStorage.getItem('mapPinColorMode');
    return pickSetting(saved, MAP_PIN_COLOR_MODES) ?? 'node';
  });

  const [nodeListStyle, setNodeListStyleState] = useState<NodeListStyle>(() => {
    const saved = localStorage.getItem('nodeListStyle');
    return pickSetting(saved, NODE_LIST_STYLES) ?? 'monochrome';
  });

  const [iconStyle, setIconStyleState] = useState<IconStyle>(() => {
    const saved = localStorage.getItem('iconStyle');
    return pickSetting(saved, ICON_STYLES) ?? 'lucide';
  });

  const [neighborInfoMinZoom, setNeighborInfoMinZoomState] = useState<number>(() => {
    const saved = localStorage.getItem('neighborInfoMinZoom');
    return saved ? parseInt(saved, 10) : 12;
  });

  const [defaultMapCenterLat, setDefaultMapCenterLatState] = useState<number | null>(() => {
    const saved = localStorage.getItem('defaultMapCenterLat');
    return saved ? parseFloat(saved) : null;
  });
  const [defaultMapCenterLon, setDefaultMapCenterLonState] = useState<number | null>(() => {
    const saved = localStorage.getItem('defaultMapCenterLon');
    return saved ? parseFloat(saved) : null;
  });
  const [defaultMapCenterZoom, setDefaultMapCenterZoomState] = useState<number | null>(() => {
    const saved = localStorage.getItem('defaultMapCenterZoom');
    return saved ? parseInt(saved, 10) : null;
  });

  const [mapCenterTargetZoom, setMapCenterTargetZoomState] = useState<number>(() => {
    const saved = localStorage.getItem('mapCenterTargetZoom');
    return saved ? parseInt(saved, 10) : DEFAULT_TARGET_ZOOM;
  });

  // #4551: `0` means "no gate" — every marker click opens its popup at any
  // zoom. Parsed with an explicit NaN guard rather than `saved ? ... : default`
  // because '0' is a legitimate stored value that the truthiness check would
  // silently discard.
  const [mapZoomGateThreshold, setMapZoomGateThresholdState] = useState<number>(() => {
    const saved = localStorage.getItem('mapZoomGateThreshold');
    if (saved === null) return DEFAULT_ZOOM_GATE_THRESHOLD;
    const parsed = parseInt(saved, 10);
    return Number.isNaN(parsed) ? DEFAULT_ZOOM_GATE_THRESHOLD : parsed;
  });

  // #5404: default ON — only an explicit 'false' turns clustering off.
  const [mapClusteringEnabled, setMapClusteringEnabledState] = useState<boolean>(() => {
    const saved = localStorage.getItem('mapClusteringEnabled');
    return saved !== 'false' && saved !== '0';
  });

  // Default landing page when visiting root URL: 'unified' or a sourceId UUID.
  const [defaultLandingPage, setDefaultLandingPageState] = useState<string>(() => {
    return localStorage.getItem('defaultLandingPage') || 'unified';
  });

  const [theme, setThemeState] = useState<Theme>(() => {
    return initialThemePreferences.effectiveTheme;
  });

  const [appearanceMode, setAppearanceModeState] = useState<AppearanceMode>(() => {
    return initialThemePreferences.appearanceMode;
  });

  const [darkTheme, setDarkThemeState] = useState<Theme>(() => {
    return initialThemePreferences.darkTheme;
  });

  const [lightTheme, setLightThemeState] = useState<Theme>(() => {
    return initialThemePreferences.lightTheme;
  });

  const activeMapTilesetMode = React.useMemo(
    () => getActiveAppearanceMode(appearanceMode, systemIsDark),
    [appearanceMode, systemIsDark],
  );

  const mapTileset = activeMapTilesetMode === 'dark' ? mapTilesetDark : mapTilesetLight;

  const [language, setLanguageState] = useState<string>(() => {
    const saved = localStorage.getItem('language');
    return saved || 'en';
  });

  // Solar monitoring settings are database-only, not persisted in localStorage
  const [solarMonitoringEnabled, setSolarMonitoringEnabledState] = useState<boolean>(false);

  // Audio notification setting - localStorage only
  const [enableAudioNotifications, setEnableAudioNotificationsState] = useState<boolean>(() => {
    const saved = localStorage.getItem('enableAudioNotifications');
    // Default to true for backward compatibility
    return saved === null ? true : saved === 'true';
  });

  // Link preview setting - server-backed (global). Defaults to true to preserve
  // the previous always-on behavior; loaded from the server in loadServerSettings.
  const [linkPreviewsEnabled, setLinkPreviewsEnabledState] = useState<boolean>(true);

  // Discard invalid GPS positions on ingest — default true (discard = historical
  // behavior); loaded from the server in loadServerSettings.
  const [discardInvalidPositions, setDiscardInvalidPositionsState] = useState<boolean>(true);

  // Discourage search-engine / LLM indexing (issue #4202) — server-backed
  // (global). Defaults to false (opt-in); loaded from the server in
  // loadServerSettings.
  const [noIndexEnabled, setNoIndexEnabledState] = useState<boolean>(false);

  // MeshCore automated-channel-send auto-retry (issue #3979) - server-backed
  // (global). Defaults to false (opt-in); loaded from the server in
  // loadServerSettings.
  const [meshcoreChannelRetryEnabled, setMeshcoreChannelRetryEnabledState] = useState<boolean>(false);

  // Node dimming settings (#4412 Phase 3: per-source, namespaced localStorage mirror only)
  const [nodeDimmingEnabled, setNodeDimmingEnabledState] = useState<boolean>(() =>
    parseNodeDisplayBoolean('nodeDimmingEnabled', readNodeDisplayLocal(sourceId, 'nodeDimmingEnabled')),
  );

  const [nodeDimmingStartHours, setNodeDimmingStartHoursState] = useState<number>(() =>
    parseNodeDisplayNumber('nodeDimmingStartHours', readNodeDisplayLocal(sourceId, 'nodeDimmingStartHours')),
  );

  const [nodeDimmingMinOpacity, setNodeDimmingMinOpacityState] = useState<number>(() =>
    parseNodeDisplayNumber('nodeDimmingMinOpacity', readNodeDisplayLocal(sourceId, 'nodeDimmingMinOpacity')),
  );

  const [nodeHopsCalculation, setNodeHopsCalculationState] = useState<NodeHopsCalculation>(() => {
    const saved = readNodeDisplayLocal(sourceId, 'nodeHopsCalculation');
    // This comparison used to omit 'nodeinfo'. Harmless only by coincidence —
    // 'nodeinfo' is also the default, so a stored 'nodeinfo' landed on the
    // right value by falling through. Change the default and it silently
    // demotes a valid stored choice.
    return pickSetting(saved, NODE_HOPS_CALCULATIONS)
      ?? (NODE_DISPLAY_STRING_DEFAULTS.nodeHopsCalculation as NodeHopsCalculation);
  });

  // hideIncompleteNodes moved here from UIContext's showIncompleteNodes
  // (#4412 Phase 3) — it is one of the ten Node Display keys and therefore
  // per-source. Stored form: true hides incomplete nodes.
  const [hideIncompleteNodes, setHideIncompleteNodesState] = useState<boolean>(() =>
    parseNodeDisplayBoolean('hideIncompleteNodes', readNodeDisplayLocal(sourceId, 'hideIncompleteNodes')),
  );

  const [temporaryTileset, setTemporaryTileset] = useState<TilesetId | null>(null);

  // Tapback emojis state (database-only, defaults to built-in emojis)
  const [tapbackEmojis, setTapbackEmojisState] = useState<TapbackEmoji[]>(DEFAULT_TAPBACK_EMOJIS);

  // Per-channel and per-DM mute state (server-side, fetched from /api/push/preferences)
  const [mutedChannels, setMutedChannels] = useState<MutedChannel[]>([]);
  const [mutedDMs, setMutedDMs] = useState<MutedDM[]>([]);

  // Custom themes state
  const [customThemes, setCustomThemes] = useState<CustomTheme[]>([]);
  const [isLoadingThemes, setIsLoadingThemes] = useState(false);

  // Custom tilesets state (database-only, not persisted in localStorage)
  const [customTilesets, setCustomTilesets] = useState<CustomTileset[]>([]);

  // Map style state (issue #4348): which MapLibre style JSON (if any) is
  // active, lifted out of NodesTab-local state so DashboardMap can also
  // render it. activeStyleId is seeded from localStorage; the server-side
  // `activeMapStyleId` setting acts as the cross-browser default.
  const [mapStyles, setMapStyles] = useState<MapStyle[]>([]);
  const [activeStyleId, setActiveStyleIdState] = useState<string | null>(() => {
    try { return localStorage.getItem('meshmonitor-activeMapStyleId') || null; } catch { return null; }
  });
  const [activeStyleJson, setActiveStyleJson] = useState<Record<string, unknown> | null>(null);

  const overlayScheme = React.useMemo<OverlayScheme>(() => {
    const customTileset = customTilesets.find(ct => `custom-${ct.id}` === mapTileset);
    return getSchemeForTileset(mapTileset, customTileset?.overlayScheme);
  }, [mapTileset, customTilesets]);

  const overlayColors = React.useMemo(() => getOverlayColors(overlayScheme), [overlayScheme]);

  const setMaxNodeAgeHours = React.useCallback((value: number) => {
    setMaxNodeAgeHoursState(value);
    writeNodeDisplayLocal(sourceId, 'maxNodeAgeHours', value.toString());
  }, [sourceId]);

  const setNodeDetailsMaxAgeHours = React.useCallback((value: number) => {
    setNodeDetailsMaxAgeHoursRaw(value);
    writeNodeDisplayLocal(sourceId, 'nodeDetailsMaxAgeHours', value.toString());
  }, [sourceId]);

  const setInactiveNodeThresholdHours = React.useCallback((value: number) => {
    setInactiveNodeThresholdHoursState(value);
    writeNodeDisplayLocal(sourceId, 'inactiveNodeThresholdHours', value.toString());
  }, [sourceId]);

  const setInactiveNodeCheckIntervalMinutes = React.useCallback((value: number) => {
    setInactiveNodeCheckIntervalMinutesState(value);
    writeNodeDisplayLocal(sourceId, 'inactiveNodeCheckIntervalMinutes', value.toString());
  }, [sourceId]);

  const setInactiveNodeCooldownHours = React.useCallback((value: number) => {
    setInactiveNodeCooldownHoursState(value);
    writeNodeDisplayLocal(sourceId, 'inactiveNodeCooldownHours', value.toString());
  }, [sourceId]);

  const setTracerouteIntervalMinutes = React.useCallback(async (value: number) => {
    setTracerouteIntervalMinutesState(value);
    localStorage.setItem('tracerouteIntervalMinutes', value.toString());

    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      const csrfToken = getCsrfToken();
      if (csrfToken) {
        headers['X-CSRF-Token'] = csrfToken;
        console.log('[Settings] ✓ CSRF token added to traceroute interval request');
      } else {
        console.error('[Settings] ✗ NO CSRF TOKEN - Request may fail!');
      }

      await fetch(`${baseUrl}/api/settings/traceroute-interval`, {
        method: 'POST',
        headers,
        credentials: 'include',
        // Name the source being viewed. Without it the server applies the
        // interval to the primary source's scheduler, whichever source the
        // Automation tab is open on.
        body: JSON.stringify({ intervalMinutes: value, ...(sourceId ? { sourceId } : {}) })
      });
    } catch (error) {
      logger.error('Error updating traceroute interval:', error);
    }
  }, [baseUrl, getCsrfToken, sourceId]);

  const setRemoteLocalStatsIntervalMinutes = React.useCallback(async (value: number) => {
    setRemoteLocalStatsIntervalMinutesState(value);
    localStorage.setItem('remoteLocalStatsIntervalMinutes', value.toString());

    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      const csrfToken = getCsrfToken();
      if (csrfToken) headers['X-CSRF-Token'] = csrfToken;

      await fetch(`${baseUrl}/api/settings/remote-localstats-interval`, {
        method: 'POST',
        headers,
        credentials: 'include',
        body: JSON.stringify({ intervalMinutes: value, ...(sourceId ? { sourceId } : {}) })
      });
    } catch (error) {
      logger.error('Error updating remote LocalStats interval:', error);
    }
  }, [baseUrl, getCsrfToken, sourceId]);

  const setTemperatureUnit = React.useCallback((unit: TemperatureUnit) => {
    setTemperatureUnitState(unit);
    localStorage.setItem('temperatureUnit', unit);
  }, []);

  const setDistanceUnit = React.useCallback((unit: DistanceUnit) => {
    setDistanceUnitState(unit);
    localStorage.setItem('distanceUnit', unit);
  }, []);

  const setPositionHistoryLineStyle = React.useCallback((style: PositionHistoryLineStyle) => {
    setPositionHistoryLineStyleState(style);
    localStorage.setItem('positionHistoryLineStyle', style);
  }, []);

  const setTelemetryVisualizationHours = React.useCallback((hours: number) => {
    setTelemetryVisualizationHoursState(hours);
    localStorage.setItem('telemetryVisualizationHours', hours.toString());
  }, []);

  const setFavoriteTelemetryStorageDays = React.useCallback((days: number) => {
    setFavoriteTelemetryStorageDaysState(days);
    localStorage.setItem('favoriteTelemetryStorageDays', days.toString());
  }, []);

  const setTelemetryRetentionDays = React.useCallback((days: number) => {
    setTelemetryRetentionDaysState(days);
    localStorage.setItem(TELEMETRY_RETENTION_DAYS_KEY, days.toString());
  }, []);

  const setPreferredSortField = React.useCallback((field: SortField) => {
    setPreferredSortFieldState(field);
    localStorage.setItem('preferredSortField', field);
  }, []);

  const setPreferredSortDirection = React.useCallback((direction: SortDirection) => {
    setPreferredSortDirectionState(direction);
    localStorage.setItem('preferredSortDirection', direction);
  }, []);

  const setPreferredDashboardSortOption = React.useCallback((option: DashboardSortOption) => {
    setPreferredDashboardSortOptionState(option);
    localStorage.setItem('preferredDashboardSortOption', option);
  }, []);

  const setTimeFormat = React.useCallback((format: TimeFormat) => {
    setTimeFormatState(format);
    localStorage.setItem('timeFormat', format);
  }, []);

  const setDateFormat = React.useCallback((format: DateFormat) => {
    setDateFormatState(format);
    localStorage.setItem('dateFormat', format);
  }, []);

  const setMapTilesets = React.useCallback(async (light: TilesetId, dark: TilesetId) => {
    setMapTilesetLightState(light);
    setMapTilesetDarkState(dark);
    localStorage.setItem('mapTilesetLight', light);
    localStorage.setItem('mapTilesetDark', dark);
    // #5015: this is a deliberate choice, so the keyless-default resolver must
    // never revisit dark again — including a choice OF cartoDark, which the
    // user may be making because they are about to paste a key.
    darkTilesetIsDefaultRef.current = false;

    const effective = getEffectiveTileset(appearanceMode, dark, light, systemIsDark);
    localStorage.setItem('mapTileset', effective);

    try {
      const csrfToken = getCsrfToken();
      const headers: HeadersInit = { 'Content-Type': 'application/json' };
      if (csrfToken) {
        headers['X-CSRF-Token'] = csrfToken;
      }

      const response = await fetch(`${baseUrl}/api/user/map-preferences`, {
        method: 'POST',
        headers,
        credentials: 'include',
        body: JSON.stringify({
          mapTileset: effective,
          mapTilesetLight: light,
          mapTilesetDark: dark,
        }),
      });

      if (!response.ok) {
        const errorText = await response.text();
        logger.debug('Failed to save per-theme map tilesets:', errorText);
      }
    } catch (error) {
      logger.debug('Failed to save per-theme map tilesets:', error);
    }
  }, [appearanceMode, systemIsDark, baseUrl, getCsrfToken]);

  const setMapTileset = React.useCallback((tilesetId: TilesetId) => {
    if (activeMapTilesetMode === 'dark') {
      void setMapTilesets(mapTilesetLight, tilesetId);
    } else {
      void setMapTilesets(tilesetId, mapTilesetDark);
    }
  }, [activeMapTilesetMode, mapTilesetLight, mapTilesetDark, setMapTilesets]);

  const setMapPinStyle = React.useCallback((style: MapPinStyle) => {
    setMapPinStyleState(style);
    localStorage.setItem('mapPinStyle', style);
  }, []);

  const setMapPinColorMode = React.useCallback((mode: MapPinColorMode) => {
    setMapPinColorModeState(mode);
    localStorage.setItem('mapPinColorMode', mode);
  }, []);

  const setNodeListStyle = React.useCallback((style: NodeListStyle) => {
    setNodeListStyleState(style);
    localStorage.setItem('nodeListStyle', style);
  }, []);

  const setIconStyle = React.useCallback((style: IconStyle) => {
    setIconStyleState(style);
    localStorage.setItem('iconStyle', style);
  }, []);

  const setNeighborInfoMinZoom = React.useCallback((zoom: number) => {
    setNeighborInfoMinZoomState(zoom);
    localStorage.setItem('neighborInfoMinZoom', String(zoom));
  }, []);

  const setDefaultMapCenterLat = React.useCallback((lat: number | null) => {
    setDefaultMapCenterLatState(lat);
    if (lat !== null) {
      localStorage.setItem('defaultMapCenterLat', String(lat));
    } else {
      localStorage.removeItem('defaultMapCenterLat');
    }
  }, []);
  const setDefaultMapCenterLon = React.useCallback((lon: number | null) => {
    setDefaultMapCenterLonState(lon);
    if (lon !== null) {
      localStorage.setItem('defaultMapCenterLon', String(lon));
    } else {
      localStorage.removeItem('defaultMapCenterLon');
    }
  }, []);
  const setDefaultMapCenterZoom = React.useCallback((zoom: number | null) => {
    setDefaultMapCenterZoomState(zoom);
    if (zoom !== null) {
      localStorage.setItem('defaultMapCenterZoom', String(zoom));
    } else {
      localStorage.removeItem('defaultMapCenterZoom');
    }
  }, []);

  const setMapCenterTargetZoom = React.useCallback((zoom: number) => {
    setMapCenterTargetZoomState(zoom);
    localStorage.setItem('mapCenterTargetZoom', String(zoom));
  }, []);

  const setMapZoomGateThreshold = React.useCallback((zoom: number) => {
    setMapZoomGateThresholdState(zoom);
    localStorage.setItem('mapZoomGateThreshold', String(zoom));
  }, []);

  const setMapClusteringEnabled = React.useCallback((enabled: boolean) => {
    setMapClusteringEnabledState(enabled);
    localStorage.setItem('mapClusteringEnabled', String(enabled));
  }, []);

  const setDefaultLandingPage = React.useCallback((value: string) => {
    const normalized = value || 'unified';
    setDefaultLandingPageState(normalized);
    localStorage.setItem('defaultLandingPage', normalized);
  }, []);

  /**
   * Load custom themes from the API
   */
  const loadCustomThemes = React.useCallback(async () => {
    setIsLoadingThemes(true);
    try {
      logger.debug('🎨 Loading custom themes from API...');
      const response = await fetch(`${baseUrl}/api/themes`, {
        credentials: 'include'
      });

      if (response.ok) {
        const data = await response.json();
        setCustomThemes(data.themes || []);
        logger.debug(`✅ Loaded ${data.themes?.length || 0} custom themes`);
      } else {
        logger.error(`❌ Failed to load custom themes: ${response.status}`);
      }
    } catch (error) {
      logger.error('Failed to load custom themes:', error);
    } finally {
      setIsLoadingThemes(false);
    }
  }, [baseUrl]);

  /**
   * Apply CSS variables for a custom theme
   */
  const applyCustomThemeCSS = React.useCallback((themeSlug: string) => {
    logger.debug(`🎨 applyCustomThemeCSS called with: ${themeSlug}`);
    logger.debug(`📋 Available custom themes (${customThemes.length}):`, customThemes.map(t => t.slug));

    const customTheme = customThemes.find(t => t.slug === themeSlug);

    if (!customTheme) {
      logger.warn(`⚠️  Custom theme not found: ${themeSlug}`);
      logger.warn(`📋 Available slugs:`, customThemes.map(t => t.slug));
      return;
    }

    logger.debug(`✅ Found custom theme:`, {
      name: customTheme.name,
      slug: customTheme.slug,
      definitionLength: customTheme.definition.length
    });

    try {
      // Definitions stored before #4567 use Catppuccin swatch keys; translate
      // on read so old themes keep working without rewriting stored rows.
      const definition = migrateLegacyThemeDefinition(JSON.parse(customTheme.definition));
      logger.debug(`📦 Parsed definition:`, definition);

      const root = document.documentElement;
      logger.debug(`🎯 Applying ${Object.keys(definition).length} CSS variables to root element`);

      // Clear optional chat bubble vars so stale values from a previous custom theme don't persist
      for (const optColor of OPTIONAL_THEME_COLORS) {
        root.style.removeProperty(themeColorKeyToCssVar(optColor));
      }

      // Apply each color as the role token it names
      Object.entries(definition).forEach(([key, value]) => {
        const cssVarName = themeColorKeyToCssVar(key);
        logger.debug(`  Setting ${cssVarName} = ${value}`);
        root.style.setProperty(cssVarName, value as string);
      });

      logger.debug(`✅ Applied custom theme: ${customTheme.name} (${themeSlug})`);
      logger.debug(`🔍 Verification - checking a few variables:`);
      logger.debug(`  --color-bg: ${root.style.getPropertyValue('--color-bg')}`);
      logger.debug(`  --color-text: ${root.style.getPropertyValue('--color-text')}`);
      logger.debug(`  --color-accent: ${root.style.getPropertyValue('--color-accent')}`);
    } catch (error) {
      logger.error(`Failed to apply custom theme ${themeSlug}:`, error);
    }
  }, [customThemes]);

  const applyTheme = React.useCallback((newTheme: Theme) => {
    logger.debug(`🔄 applyTheme called with: ${newTheme}`);
    setThemeState(newTheme);
    localStorage.setItem('theme', newTheme);

    // Check if this is a built-in or custom theme
    const isBuiltIn = BUILT_IN_THEMES.includes(newTheme as BuiltInTheme);
    logger.debug(`📝 Is built-in theme: ${isBuiltIn}`);

    if (isBuiltIn) {
      // Built-in theme: use data-theme attribute
      document.documentElement.setAttribute('data-theme', newTheme);
      // Remove optional chat bubble vars from any previous custom theme
      for (const optColor of OPTIONAL_THEME_COLORS) {
        document.documentElement.style.removeProperty(themeColorKeyToCssVar(optColor));
      }
      logger.debug(`✅ Applied built-in theme: ${newTheme}`);
    } else {
      // Custom theme: apply CSS variables dynamically
      // Set a generic data-theme attribute for base styles
      logger.debug(`🎨 Setting data-theme="custom" and applying custom CSS`);
      document.documentElement.setAttribute('data-theme', 'custom');
      logger.debug(`📋 Current customThemes array length: ${customThemes.length}`);
      // Apply the custom theme CSS
      applyCustomThemeCSS(newTheme);
    }
  }, [applyCustomThemeCSS]);

  const applyAppearancePreferences = React.useCallback((
    mode: AppearanceMode,
    nextDarkTheme: Theme,
    nextLightTheme: Theme,
    nextSystemIsDark = systemIsDark
  ) => {
    applyTheme(getEffectiveTheme(mode, nextDarkTheme, nextLightTheme, nextSystemIsDark));
  }, [applyTheme, systemIsDark]);

  const setAppearanceMode = React.useCallback((mode: AppearanceMode) => {
    setAppearanceModeState(mode);
    localStorage.setItem('appearanceMode', mode);
  }, []);

  const setDarkTheme = React.useCallback((newTheme: Theme) => {
    setDarkThemeState(newTheme);
    localStorage.setItem('darkTheme', newTheme);
  }, []);

  const setLightTheme = React.useCallback((newTheme: Theme) => {
    setLightThemeState(newTheme);
    localStorage.setItem('lightTheme', newTheme);
  }, []);

  const setTheme = React.useCallback((newTheme: Theme) => {
    setAppearanceModeState('dark');
    setDarkThemeState(newTheme);
    setLightThemeState(newTheme);
    localStorage.setItem('appearanceMode', 'dark');
    localStorage.setItem('darkTheme', newTheme);
    localStorage.setItem('lightTheme', newTheme);
    applyTheme(newTheme);
  }, [applyTheme]);

  const setLanguage = React.useCallback(async (lang: string) => {
    setLanguageState(lang);
    localStorage.setItem('language', lang);
    void i18n.changeLanguage(lang);

    // Persist to database for logged-in users (fire and forget)
    try {
      const csrfToken = getCsrfToken();
      const headers: HeadersInit = { 'Content-Type': 'application/json' };
      if (csrfToken) headers['X-CSRF-Token'] = csrfToken;

      await fetch(`${baseUrl}/api/settings`, {
        method: 'POST',
        headers,
        credentials: 'include',
        body: JSON.stringify({ language: lang })
      });
      logger.debug(`✅ Language preference saved to server: ${lang}`);
    } catch (error) {
      logger.debug('Failed to save language preference to server:', error);
    }
  }, [baseUrl, getCsrfToken]);

  // Link preview setter updates state only - value is persisted server-side
  const setLinkPreviewsEnabled = React.useCallback((enabled: boolean) => {
    setLinkPreviewsEnabledState(enabled);
  }, []);

  // Discard-invalid-positions setter updates state only - persisted server-side.
  // Also sync the module mirror SYNCHRONOUSLY (#4157) so the map display filters
  // (pure utils that can't read context) honor the toggle on the very next render
  // — an effect would lag a frame, leaving (0,0) hidden until the next data poll.
  const setDiscardInvalidPositions = React.useCallback((enabled: boolean) => {
    setDiscardInvalidPositionsDisplay(enabled);
    setDiscardInvalidPositionsState(enabled);
  }, []);

  // No-index setter updates state only - value is persisted server-side
  const setNoIndexEnabled = React.useCallback((enabled: boolean) => {
    setNoIndexEnabledState(enabled);
  }, []);

  // MeshCore channel-retry setter updates state only - persisted server-side
  const setMeshcoreChannelRetryEnabled = React.useCallback((enabled: boolean) => {
    setMeshcoreChannelRetryEnabledState(enabled);
  }, []);

  // Solar monitoring setters update state only - values are persisted server-side
  const setSolarMonitoringEnabled = React.useCallback((enabled: boolean) => {
    setSolarMonitoringEnabledState(enabled);
  }, []);

  const setEnableAudioNotifications = React.useCallback((enabled: boolean) => {
    setEnableAudioNotificationsState(enabled);
    localStorage.setItem('enableAudioNotifications', enabled.toString());
  }, []);

  const setNodeDimmingEnabled = React.useCallback((enabled: boolean) => {
    setNodeDimmingEnabledState(enabled);
    writeNodeDisplayLocal(sourceId, 'nodeDimmingEnabled', enabled.toString());
  }, [sourceId]);

  const setNodeDimmingStartHours = React.useCallback((hours: number) => {
    setNodeDimmingStartHoursState(hours);
    writeNodeDisplayLocal(sourceId, 'nodeDimmingStartHours', hours.toString());
  }, [sourceId]);

  const setNodeDimmingMinOpacity = React.useCallback((opacity: number) => {
    setNodeDimmingMinOpacityState(opacity);
    writeNodeDisplayLocal(sourceId, 'nodeDimmingMinOpacity', opacity.toString());
  }, [sourceId]);

  const setNodeHopsCalculation = React.useCallback((calculation: NodeHopsCalculation) => {
    setNodeHopsCalculationState(calculation);
    writeNodeDisplayLocal(sourceId, 'nodeHopsCalculation', calculation);
  }, [sourceId]);

  const setHideIncompleteNodes = React.useCallback((hide: boolean) => {
    setHideIncompleteNodesState(hide);
    writeNodeDisplayLocal(sourceId, 'hideIncompleteNodes', hide.toString());
  }, [sourceId]);

  /**
   * Set tapback emojis and save to database
   */
  // Mutes live on the per-source notification preferences row (#5487) — the
  // same row push/Apprise filtering and the unread-count routes read. Before
  // #5487 these calls omitted sourceId, so mutes landed on the '' (default)
  // row and stopped blocking push once the user saved per-source settings.
  //
  // A source with no row of its own is answered with the built-in defaults.
  // On a Meshtastic source the server adds the active mutes from the user's
  // legacy '' row and flags it (`sourceFallback: true`). Those lists are keyed
  // by Meshtastic channel number / node id, so the server never adds them for
  // a non-Meshtastic source; this check stays as a second guard for a view
  // whose source type the server could not resolve.
  const muteScopeIsMeshtastic = sourceType !== 'meshcore'
    && !isMeshCoreMqttFedSourceType(sourceType)
    && sourceType !== 'reticulum';

  const authCtx = useContext(AuthContext);
  const muteViewerSignedIn = authCtx ? authCtx.authStatus?.authenticated === true : true;

  const fetchNotificationPrefs = useCallback(async (): Promise<Record<string, unknown>> => {
    const qs = sourceId ? `?sourceId=${encodeURIComponent(sourceId)}` : '';
    const prefs = await api.get<Record<string, unknown>>(`/api/push/preferences${qs}`);
    const { sourceFallback, ...rest } = prefs ?? {};
    if (sourceFallback === true && !muteScopeIsMeshtastic) {
      return { ...rest, mutedChannels: [], mutedDMs: [] };
    }
    return rest;
  }, [sourceId, muteScopeIsMeshtastic]);

  // Load mute preferences for the active source. Re-runs when the source
  // changes so a provider that outlives a source switch never shows (or
  // saves over) another source's mutes.
  const loadMutePreferences = useCallback(async () => {
    try {
      const prefs = await fetchNotificationPrefs();
      setMutedChannels(Array.isArray(prefs.mutedChannels) ? prefs.mutedChannels as MutedChannel[] : []);
      setMutedDMs(Array.isArray(prefs.mutedDMs) ? prefs.mutedDMs as MutedDM[] : []);
    } catch (error) {
      setMutedChannels([]);
      setMutedDMs([]);
      logger.debug('Could not load notification preferences (mute state):', error);
    }
  }, [fetchNotificationPrefs]);

  /**
   * Save one mute list for the active source. The server merges the posted
   * fields onto the stored row, so this sends only the list it changes: a save
   * here never reverts a change made on the Notifications tab, and a
   * channel-mute save never rewrites the DM list (or the reverse).
   *
   * No client-side read-modify-write, so there is no path where a failed read
   * posts defaults over the user's other settings. On a failed save the caller
   * reverts its optimistic state.
   */
  const saveMutePreferences = useCallback(async (
    patch: { mutedChannels?: MutedChannel[]; mutedDMs?: MutedDM[] },
  ) => {
    await api.post('/api/push/preferences', {
      ...patch,
      sourceId: sourceId ?? undefined,
    });
  }, [sourceId]);

  const muteChannel = useCallback(async (channelId: number, muteUntil: number | null, allowMentions?: boolean) => {
    const next = [
      ...mutedChannels.filter(r => r.channelId !== channelId),
      { channelId, muteUntil, ...(allowMentions ? { allowMentions: true } : {}) },
    ];
    setMutedChannels(next);
    try {
      await saveMutePreferences({ mutedChannels: next });
    } catch (error) {
      setMutedChannels(mutedChannels);
      logger.warn('Could not save mute settings; change reverted:', error);
    }
  }, [mutedChannels, saveMutePreferences]);

  const unmuteChannel = useCallback(async (channelId: number) => {
    const next = mutedChannels.filter(r => r.channelId !== channelId);
    setMutedChannels(next);
    try {
      await saveMutePreferences({ mutedChannels: next });
    } catch (error) {
      setMutedChannels(mutedChannels);
      logger.warn('Could not save mute settings; change reverted:', error);
    }
  }, [mutedChannels, saveMutePreferences]);

  const muteDM = useCallback(async (nodeUuid: string, muteUntil: number | null, allowMentions?: boolean) => {
    const next = [
      ...mutedDMs.filter(r => r.nodeUuid !== nodeUuid),
      { nodeUuid, muteUntil, ...(allowMentions ? { allowMentions: true } : {}) },
    ];
    setMutedDMs(next);
    try {
      await saveMutePreferences({ mutedDMs: next });
    } catch (error) {
      setMutedDMs(mutedDMs);
      logger.warn('Could not save mute settings; change reverted:', error);
    }
  }, [mutedDMs, saveMutePreferences]);

  const unmuteDM = useCallback(async (nodeUuid: string) => {
    const next = mutedDMs.filter(r => r.nodeUuid !== nodeUuid);
    setMutedDMs(next);
    try {
      await saveMutePreferences({ mutedDMs: next });
    } catch (error) {
      setMutedDMs(mutedDMs);
      logger.warn('Could not save mute settings; change reverted:', error);
    }
  }, [mutedDMs, saveMutePreferences]);

  const isChannelMuted = useCallback((channelId: number): boolean => {
    const rule = mutedChannels.find(r => r.channelId === channelId);
    return !!rule && (rule.muteUntil === null || rule.muteUntil > Date.now());
  }, [mutedChannels]);

  const isDMMuted = useCallback((nodeUuid: string): boolean => {
    const rule = mutedDMs.find(r => r.nodeUuid === nodeUuid);
    return !!rule && (rule.muteUntil === null || rule.muteUntil > Date.now());
  }, [mutedDMs]);

  const setTapbackEmojis = React.useCallback(async (emojis: TapbackEmoji[]) => {
    setTapbackEmojisState(emojis);

    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      const csrfToken = getCsrfToken();
      if (csrfToken) {
        headers['X-CSRF-Token'] = csrfToken;
      }

      const response = await fetch(`${baseUrl}/api/settings`, {
        method: 'POST',
        headers,
        credentials: 'include',
        body: JSON.stringify({
          customTapbackEmojis: JSON.stringify(emojis)
        })
      });
      // A refused save is a failure too, so the editor does not report it as saved (#6365).
      if (!response.ok) throw new Error(`HTTP ${response.status}`);

      logger.debug(`✅ Tapback emojis saved (${emojis.length} emojis)`);
    } catch (error) {
      logger.error('Failed to save tapback emojis:', error);
      throw error;
    }
  }, [baseUrl, getCsrfToken]);

  /**
   * Add a new custom tileset
   */
  const addCustomTileset = React.useCallback(async (tileset: Omit<CustomTileset, 'id' | 'createdAt' | 'updatedAt'>) => {
    const now = Date.now();
    const newTileset: CustomTileset = {
      ...tileset,
      id: `custom-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
      createdAt: now,
      updatedAt: now
    };

    const updated = [...customTilesets, newTileset];
    setCustomTilesets(updated);

    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      const csrfToken = getCsrfToken();
      if (csrfToken) {
        headers['X-CSRF-Token'] = csrfToken;
      }

      await fetch(`${baseUrl}/api/settings`, {
        method: 'POST',
        headers,
        credentials: 'include',
        body: JSON.stringify({
          customTilesets: JSON.stringify(updated)
        })
      });

      logger.debug('✅ Custom tileset added:', newTileset.name);
    } catch (error) {
      logger.error('Failed to save custom tileset:', error);
      // Revert on error
      setCustomTilesets(customTilesets);
      throw error;
    }
  }, [customTilesets, baseUrl, getCsrfToken]);

  /**
   * Update an existing custom tileset
   */
  const updateCustomTileset = React.useCallback(async (id: string, updates: Partial<Omit<CustomTileset, 'id' | 'createdAt' | 'updatedAt'>>) => {
    const updated = customTilesets.map(ct =>
      ct.id === id ? { ...ct, ...updates, updatedAt: Date.now() } : ct
    );
    setCustomTilesets(updated);

    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      const csrfToken = getCsrfToken();
      if (csrfToken) {
        headers['X-CSRF-Token'] = csrfToken;
      }

      await fetch(`${baseUrl}/api/settings`, {
        method: 'POST',
        headers,
        credentials: 'include',
        body: JSON.stringify({
          customTilesets: JSON.stringify(updated)
        })
      });

      logger.debug('✅ Custom tileset updated:', id);
    } catch (error) {
      logger.error('Failed to update custom tileset:', error);
      // Revert on error
      setCustomTilesets(customTilesets);
      throw error;
    }
  }, [customTilesets, baseUrl, getCsrfToken]);

  /**
   * Delete a custom tileset
   */
  const deleteCustomTileset = React.useCallback(async (id: string) => {
    const updated = customTilesets.filter(ct => ct.id !== id);
    setCustomTilesets(updated);

    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      const csrfToken = getCsrfToken();
      if (csrfToken) {
        headers['X-CSRF-Token'] = csrfToken;
      }

      await fetch(`${baseUrl}/api/settings`, {
        method: 'POST',
        headers,
        credentials: 'include',
        body: JSON.stringify({
          customTilesets: JSON.stringify(updated)
        })
      });

      logger.debug('✅ Custom tileset deleted:', id);
    } catch (error) {
      logger.error('Failed to delete custom tileset:', error);
      // Revert on error
      setCustomTilesets(customTilesets);
      throw error;
    }
  }, [customTilesets, baseUrl, getCsrfToken]);

  /**
   * Load the map style manifest and resolve which style (if any) is active
   * (issue #4348). Resolution order: localStorage (per-browser override) >
   * the server-side `activeMapStyleId` setting (cross-browser default) > none.
   * Reads localStorage directly (rather than closing over `activeStyleId`
   * state) so this callback has a stable identity and is safe to re-run
   * (e.g. after MapStyleManager uploads/deletes a style) without re-firing
   * its mount effect.
   */
  const loadMapStyles = React.useCallback(async () => {
    try {
      const data = await api.get<MapStyle[]>('/api/map-styles/styles');
      if (!Array.isArray(data)) return;
      setMapStyles(data);

      let resolvedStyleId: string | null = null;
      try { resolvedStyleId = localStorage.getItem('meshmonitor-activeMapStyleId') || null; } catch { /* ignore */ }

      if (!resolvedStyleId) {
        // No localStorage value — fall back to the server-side default.
        try {
          const settings = await api.get<{ activeMapStyleId?: string }>('/api/settings');
          if (settings.activeMapStyleId) {
            resolvedStyleId = settings.activeMapStyleId;
            setActiveStyleIdState(resolvedStyleId);
          }
        } catch { /* ignore settings fetch failure */ }
      } else {
        setActiveStyleIdState(resolvedStyleId);
      }

      if (resolvedStyleId && data.some((s: MapStyle) => s.id === resolvedStyleId)) {
        try {
          setActiveStyleJson(await api.get<Record<string, unknown>>(`/api/map-styles/styles/${resolvedStyleId}/data`));
        } catch (error) {
          logger.error('Failed to fetch active map style data:', error);
        }
      } else if (resolvedStyleId) {
        // Saved style no longer exists — clear it.
        setActiveStyleIdState(null);
        try { localStorage.removeItem('meshmonitor-activeMapStyleId'); } catch { /* ignore */ }
      }
    } catch (error) {
      logger.error('Failed to load map styles:', error);
    }
  }, []);

  /**
   * Mark a map style active (or clear it with `null`), persisting the choice
   * to localStorage (per-browser) and the server-side `activeMapStyleId`
   * setting (cross-browser default), then loads its style JSON.
   */
  const setActiveMapStyleId = React.useCallback(async (id: string | null) => {
    setActiveStyleIdState(id);
    try {
      if (id) localStorage.setItem('meshmonitor-activeMapStyleId', id);
      else localStorage.removeItem('meshmonitor-activeMapStyleId');
    } catch { /* ignore */ }

    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      const csrfToken = getCsrfToken();
      if (csrfToken) {
        headers['X-CSRF-Token'] = csrfToken;
      }

      await fetch(`${baseUrl}/api/settings`, {
        method: 'POST',
        headers,
        credentials: 'include',
        body: JSON.stringify({ activeMapStyleId: id ?? '' })
      });

      logger.debug('✅ Active map style setting saved:', id);
    } catch (error) {
      logger.error('Failed to save active map style setting:', error);
    }

    if (id) {
      try {
        setActiveStyleJson(await api.get<Record<string, unknown>>(`/api/map-styles/styles/${id}/data`));
      } catch (error) {
        logger.error('Failed to fetch map style data:', error);
      }
    } else {
      setActiveStyleJson(null);
    }
  }, [baseUrl, getCsrfToken]);

  // Load settings from server on mount, and re-run on sourceId change (#4412
  // Phase 3 / D1 — copies AutomationContext's precedent). SettingsProvider is
  // not always inside a Router, so the sourceId query string is built inline
  // rather than via useSourceQuery(), which is component-only.
  React.useEffect(() => {
    const sourceQuery = sourceId ? `?sourceId=${encodeURIComponent(sourceId)}` : '';

    // #4412 Phase 3 (D1): synchronously re-seed the nine Node Display states
    // this context owns for the NEW sourceId, before the fetch below
    // resolves. Without this, a sourceId change that doesn't remount the
    // provider leaves the previous source's values on screen until the
    // network round-trip lands. `readNodeDisplayLocal` returns null (→ the
    // hardcoded default) both when sourceId is null and when nothing has
    // been saved locally for it yet.
    setMaxNodeAgeHoursState(parseNodeDisplayNumber('maxNodeAgeHours', readNodeDisplayLocal(sourceId, 'maxNodeAgeHours')));
    {
      const raw = readNodeDisplayLocal(sourceId, 'nodeDetailsMaxAgeHours');
      const n = raw !== null && raw !== '' ? Number(raw) : NaN;
      const R = NODE_DETAILS_MAX_AGE_HOURS_RANGE;
      setNodeDetailsMaxAgeHoursRaw(Number.isFinite(n) && n >= R.min && n <= R.max ? Math.trunc(n) : null);
    }
    setInactiveNodeThresholdHoursState(parseNodeDisplayNumber('inactiveNodeThresholdHours', readNodeDisplayLocal(sourceId, 'inactiveNodeThresholdHours')));
    setInactiveNodeCheckIntervalMinutesState(parseNodeDisplayNumber('inactiveNodeCheckIntervalMinutes', readNodeDisplayLocal(sourceId, 'inactiveNodeCheckIntervalMinutes')));
    setInactiveNodeCooldownHoursState(parseNodeDisplayNumber('inactiveNodeCooldownHours', readNodeDisplayLocal(sourceId, 'inactiveNodeCooldownHours')));
    setNodeDimmingEnabledState(parseNodeDisplayBoolean('nodeDimmingEnabled', readNodeDisplayLocal(sourceId, 'nodeDimmingEnabled')));
    setNodeDimmingStartHoursState(parseNodeDisplayNumber('nodeDimmingStartHours', readNodeDisplayLocal(sourceId, 'nodeDimmingStartHours')));
    setNodeDimmingMinOpacityState(parseNodeDisplayNumber('nodeDimmingMinOpacity', readNodeDisplayLocal(sourceId, 'nodeDimmingMinOpacity')));
    setHideIncompleteNodesState(parseNodeDisplayBoolean('hideIncompleteNodes', readNodeDisplayLocal(sourceId, 'hideIncompleteNodes')));
    {
      const savedHops = readNodeDisplayLocal(sourceId, 'nodeHopsCalculation');
      setNodeHopsCalculationState(
        pickSetting(savedHops, NODE_HOPS_CALCULATIONS)
          ?? (NODE_DISPLAY_STRING_DEFAULTS.nodeHopsCalculation as NodeHopsCalculation),
      );
    }

    const loadServerSettings = async () => {
      try {
        logger.debug('🔄 Loading settings from server...');
        const response = await fetch(`${baseUrl}/api/settings${sourceQuery}`, {
          credentials: 'include'
        });

        if (response.ok) {
          const settings = await response.json();
          logger.debug('📥 Received settings from server:', settings);

          // The nine Node Display keys this context owns are per-source
          // (#4412 Phase 3 / D1). When sourceId is null the synchronous
          // re-seed above already applied the hardcoded defaults; skip
          // applying anything from the (unscoped, legacy-global) response so
          // that value can never leak in. D5 (settingsRoutes.ts) means a
          // scoped response for a source with no seeded row simply omits
          // these keys, which the `!== undefined` guards below already
          // handle correctly.
          if (sourceId) {
            if (settings.maxNodeAgeHours !== undefined) {
              const value = parseNodeDisplayNumber('maxNodeAgeHours', settings.maxNodeAgeHours);
              setMaxNodeAgeHoursState(value);
              writeNodeDisplayLocal(sourceId, 'maxNodeAgeHours', value.toString());
            }

            if (settings.nodeDetailsMaxAgeHours !== undefined) {
              const fallback = parseNodeDisplayNumber('maxNodeAgeHours', settings.maxNodeAgeHours);
              const value = parseNodeDetailsMaxAgeHours(settings.nodeDetailsMaxAgeHours, fallback);
              setNodeDetailsMaxAgeHoursRaw(value);
              writeNodeDisplayLocal(sourceId, 'nodeDetailsMaxAgeHours', value.toString());
            }

            if (settings.inactiveNodeThresholdHours !== undefined) {
              const value = parseNodeDisplayNumber('inactiveNodeThresholdHours', settings.inactiveNodeThresholdHours);
              setInactiveNodeThresholdHoursState(value);
              writeNodeDisplayLocal(sourceId, 'inactiveNodeThresholdHours', value.toString());
            }

            if (settings.inactiveNodeCheckIntervalMinutes !== undefined) {
              const value = parseNodeDisplayNumber('inactiveNodeCheckIntervalMinutes', settings.inactiveNodeCheckIntervalMinutes);
              setInactiveNodeCheckIntervalMinutesState(value);
              writeNodeDisplayLocal(sourceId, 'inactiveNodeCheckIntervalMinutes', value.toString());
            }

            if (settings.inactiveNodeCooldownHours !== undefined) {
              const value = parseNodeDisplayNumber('inactiveNodeCooldownHours', settings.inactiveNodeCooldownHours);
              setInactiveNodeCooldownHoursState(value);
              writeNodeDisplayLocal(sourceId, 'inactiveNodeCooldownHours', value.toString());
            }

            if (settings.nodeHopsCalculation !== undefined) {
              // Already validated before this change — moved onto the shared
              // list so there is exactly one copy of the valid values.
              const value = pickSetting(settings.nodeHopsCalculation, NODE_HOPS_CALCULATIONS)
                ?? (NODE_DISPLAY_STRING_DEFAULTS.nodeHopsCalculation as NodeHopsCalculation);
              setNodeHopsCalculationState(value);
              writeNodeDisplayLocal(sourceId, 'nodeHopsCalculation', value);
            }

            if (settings.hideIncompleteNodes !== undefined) {
              const value = parseNodeDisplayBoolean('hideIncompleteNodes', settings.hideIncompleteNodes);
              setHideIncompleteNodesState(value);
              writeNodeDisplayLocal(sourceId, 'hideIncompleteNodes', value.toString());
            }

            if (settings.nodeDimmingEnabled !== undefined) {
              const value = parseNodeDisplayBoolean('nodeDimmingEnabled', settings.nodeDimmingEnabled);
              setNodeDimmingEnabledState(value);
              writeNodeDisplayLocal(sourceId, 'nodeDimmingEnabled', value.toString());
            }

            if (settings.nodeDimmingStartHours !== undefined) {
              const value = parseNodeDisplayNumber('nodeDimmingStartHours', settings.nodeDimmingStartHours);
              setNodeDimmingStartHoursState(value);
              writeNodeDisplayLocal(sourceId, 'nodeDimmingStartHours', value.toString());
            }

            if (settings.nodeDimmingMinOpacity !== undefined) {
              const value = parseNodeDisplayNumber('nodeDimmingMinOpacity', settings.nodeDimmingMinOpacity);
              setNodeDimmingMinOpacityState(value);
              writeNodeDisplayLocal(sourceId, 'nodeDimmingMinOpacity', value.toString());
            }
          }

          {
            const v = pickSetting(settings.temperatureUnit, TEMPERATURE_UNITS);
            if (v) {
              setTemperatureUnitState(v);
              localStorage.setItem('temperatureUnit', v);
            }
          }

          {
            const v = pickSetting(settings.distanceUnit, DISTANCE_UNITS);
            if (v) {
              setDistanceUnitState(v);
              localStorage.setItem('distanceUnit', v);
            }
          }

          {
            const v = pickSetting(settings.positionHistoryLineStyle, POSITION_HISTORY_LINE_STYLES);
            if (v) {
              setPositionHistoryLineStyleState(v);
              localStorage.setItem('positionHistoryLineStyle', v);
            }
          }

          if (settings.telemetryVisualizationHours) {
            const value = parseInt(settings.telemetryVisualizationHours);
            if (!isNaN(value)) {
              setTelemetryVisualizationHoursState(value);
              localStorage.setItem('telemetryVisualizationHours', value.toString());
            }
          }

          if (settings.favoriteTelemetryStorageDays) {
            const value = parseInt(settings.favoriteTelemetryStorageDays);
            if (!isNaN(value)) {
              setFavoriteTelemetryStorageDaysState(value);
              localStorage.setItem('favoriteTelemetryStorageDays', value.toString());
            }
          }

          {
            const value = clampTelemetryRetentionDays(settings.telemetryRetentionDays);
            setTelemetryRetentionDaysState(value);
            localStorage.setItem(TELEMETRY_RETENTION_DAYS_KEY, value.toString());
          }

          if (settings.tracerouteIntervalMinutes !== undefined) {
            const value = parseInt(settings.tracerouteIntervalMinutes);
            if (!isNaN(value)) {
              setTracerouteIntervalMinutesState(value);
              localStorage.setItem('tracerouteIntervalMinutes', value.toString());
            }
          }

          if (settings.remoteLocalStatsIntervalMinutes !== undefined) {
            const value = parseInt(settings.remoteLocalStatsIntervalMinutes);
            if (!isNaN(value)) {
              setRemoteLocalStatsIntervalMinutesState(value);
              localStorage.setItem('remoteLocalStatsIntervalMinutes', value.toString());
            }
          }

          {
            const v = pickSetting(settings.preferredSortField, SORT_FIELDS);
            if (v) {
              setPreferredSortFieldState(v);
              localStorage.setItem('preferredSortField', v);
            }
          }

          {
            const v = pickSetting(settings.preferredSortDirection, SORT_DIRECTIONS);
            if (v) {
              setPreferredSortDirectionState(v);
              localStorage.setItem('preferredSortDirection', v);
            }
          }

          {
            const v = pickSetting(settings.preferredDashboardSortOption, DASHBOARD_SORT_OPTIONS);
            if (v) {
              setPreferredDashboardSortOptionState(v);
              localStorage.setItem('preferredDashboardSortOption', v);
            }
          }

          {
            const v = pickSetting(settings.timeFormat, TIME_FORMATS);
            if (v) {
              setTimeFormatState(v);
              localStorage.setItem('timeFormat', v);
            }
          }

          {
            const v = pickSetting(settings.dateFormat, DATE_FORMATS);
            if (v) {
              setDateFormatState(v);
              localStorage.setItem('dateFormat', v);
            }
          }

          // Server-global Carto API key (#4934). Absent/blank ⇒ null (no key).
          // Read BEFORE the tileset block below, which needs it to resolve the
          // dark default (#5015).
          const nextCartoApiKey =
            typeof settings.cartoApiKey === 'string' && settings.cartoApiKey.length > 0
              ? settings.cartoApiKey
              : null;
          setCartoApiKeyState(nextCartoApiKey);

          if (settings.mapTileset || settings.mapTilesetLight || settings.mapTilesetDark) {
            const legacyTilesets = resolveLegacyMapTilesets(settings.mapTileset);
            const nextLight = settings.mapTilesetLight || legacyTilesets.light;
            // A server-stored dark preference is a real choice; a legacy
            // `mapTileset` that is merely DEFAULT_TILESET_ID is not — see
            // wasDarkTilesetChosen for why that distinction is load-bearing.
            const darkWasChosen = wasDarkTilesetChosen(settings.mapTilesetDark, settings.mapTileset);
            const nextDark = settings.mapTilesetDark || legacyTilesets.dark;
            setMapTilesetLightState(nextLight);
            setMapTilesetDarkState(nextDark);
            localStorage.setItem('mapTilesetLight', nextLight);
            localStorage.setItem('mapTilesetDark', nextDark);
            if (darkWasChosen) darkTilesetIsDefaultRef.current = false;
          }

          // #5015: nobody has chosen a dark basemap, so pick the default that
          // actually works with the key this deployment has. Runs here rather
          // than at init because the key is only known once this response
          // lands. Not persisted — leaving it unwritten means adding a Carto
          // key later promotes the user back to cartoDark on next load,
          // instead of pinning them to the fallback forever.
          if (darkTilesetIsDefaultRef.current) {
            setMapTilesetDarkState(resolveDefaultDarkTileset(nextCartoApiKey));
          }

          {
            const v = pickSetting(settings.mapPinStyle, MAP_PIN_STYLES);
            if (v) {
              setMapPinStyleState(v);
              localStorage.setItem('mapPinStyle', v);
            }
          }

          {
            const v = pickSetting(settings.mapPinColorMode, MAP_PIN_COLOR_MODES);
            if (v) {
              setMapPinColorModeState(v);
              localStorage.setItem('mapPinColorMode', v);
            }
          }

          {
            const v = pickSetting(settings.nodeListStyle, NODE_LIST_STYLES);
            if (v) {
              setNodeListStyleState(v);
              localStorage.setItem('nodeListStyle', v);
            }
          }

          {
            const v = pickSetting(settings.iconStyle, ICON_STYLES);
            if (v) {
              setIconStyleState(v);
              localStorage.setItem('iconStyle', v);
            }
          }

          if (settings.neighborInfoMinZoom !== undefined) {
            const zoom = parseInt(settings.neighborInfoMinZoom, 10);
            if (!isNaN(zoom)) {
              setNeighborInfoMinZoomState(zoom);
              localStorage.setItem('neighborInfoMinZoom', String(zoom));
            }
          }

          if (settings.defaultMapCenterLat !== undefined) {
            const lat = parseFloat(settings.defaultMapCenterLat);
            if (!isNaN(lat) && lat >= -90 && lat <= 90) {
              setDefaultMapCenterLatState(lat);
              localStorage.setItem('defaultMapCenterLat', String(lat));
            } else {
              setDefaultMapCenterLatState(null);
              localStorage.removeItem('defaultMapCenterLat');
            }
          }
          if (settings.defaultMapCenterLon !== undefined) {
            const lon = parseFloat(settings.defaultMapCenterLon);
            if (!isNaN(lon) && lon >= -180 && lon <= 180) {
              setDefaultMapCenterLonState(lon);
              localStorage.setItem('defaultMapCenterLon', String(lon));
            } else {
              setDefaultMapCenterLonState(null);
              localStorage.removeItem('defaultMapCenterLon');
            }
          }
          if (settings.defaultMapCenterZoom !== undefined) {
            const zoom = parseInt(settings.defaultMapCenterZoom, 10);
            if (!isNaN(zoom) && zoom >= 1 && zoom <= 18) {
              setDefaultMapCenterZoomState(zoom);
              localStorage.setItem('defaultMapCenterZoom', String(zoom));
            } else {
              setDefaultMapCenterZoomState(null);
              localStorage.removeItem('defaultMapCenterZoom');
            }
          }

          if (settings.mapCenterTargetZoom !== undefined) {
            const zoom = parseInt(settings.mapCenterTargetZoom, 10);
            if (!isNaN(zoom) && zoom >= 1 && zoom <= 18) {
              setMapCenterTargetZoomState(zoom);
              localStorage.setItem('mapCenterTargetZoom', String(zoom));
            }
          }

          // #4551: range starts at 0 (not 1) — 0 is the "gate disabled" value.
          if (settings.mapZoomGateThreshold !== undefined) {
            const zoom = parseInt(settings.mapZoomGateThreshold, 10);
            if (!isNaN(zoom) && zoom >= 0 && zoom <= 18) {
              setMapZoomGateThresholdState(zoom);
              localStorage.setItem('mapZoomGateThreshold', String(zoom));
            }
          }

          // #5404: saved as 'true'/'false' (like elevationEnabled); '0' is
          // also read as off so a hand-set value can't flip it back on.
          if (settings.mapClusteringEnabled !== undefined) {
            const raw = String(settings.mapClusteringEnabled);
            const enabled = raw !== 'false' && raw !== '0';
            setMapClusteringEnabledState(enabled);
            localStorage.setItem('mapClusteringEnabled', String(enabled));
          }

          if (typeof settings.defaultLandingPage === 'string' && settings.defaultLandingPage.length > 0) {
            setDefaultLandingPageState(settings.defaultLandingPage);
            localStorage.setItem('defaultLandingPage', settings.defaultLandingPage);
          }

          if (
            typeof settings.theme === 'string' ||
            typeof settings.appearanceMode === 'string' ||
            typeof settings.darkTheme === 'string' ||
            typeof settings.lightTheme === 'string'
          ) {
            const hasNewThemePreferences = (
              isAppearanceMode(settings.appearanceMode) ||
              typeof settings.darkTheme === 'string' ||
              typeof settings.lightTheme === 'string'
            );
            const legacyTheme = typeof settings.theme === 'string' ? settings.theme as Theme : null;
            const nextAppearanceMode: AppearanceMode = isAppearanceMode(settings.appearanceMode)
              ? settings.appearanceMode
              : legacyTheme && legacyTheme !== DEFAULT_DARK_THEME && !hasNewThemePreferences
                ? 'dark'
                : 'system';
            const nextDarkTheme: Theme = typeof settings.darkTheme === 'string'
              ? settings.darkTheme
              : legacyTheme && legacyTheme !== DEFAULT_DARK_THEME && !hasNewThemePreferences
                ? legacyTheme
                : DEFAULT_DARK_THEME;
            const nextLightTheme: Theme = typeof settings.lightTheme === 'string'
              ? settings.lightTheme
              : legacyTheme && legacyTheme !== DEFAULT_DARK_THEME && !hasNewThemePreferences
                ? legacyTheme
                : DEFAULT_LIGHT_THEME;

            setAppearanceModeState(nextAppearanceMode);
            setDarkThemeState(nextDarkTheme);
            setLightThemeState(nextLightTheme);
            localStorage.setItem('appearanceMode', nextAppearanceMode);
            localStorage.setItem('darkTheme', nextDarkTheme);
            localStorage.setItem('lightTheme', nextLightTheme);
          }

          if (settings.language) {
            setLanguageState(settings.language);
            localStorage.setItem('language', settings.language);
            void i18n.changeLanguage(settings.language);
            logger.debug(`🌐 Language loaded from server: ${settings.language}`);
          }

          // Link previews - database-only. Absent key means default (enabled);
          // only an explicit '0'/'false' turns it off.
          if (settings.linkPreviewsEnabled !== undefined) {
            const enabled = !(settings.linkPreviewsEnabled === '0' || settings.linkPreviewsEnabled === 'false');
            setLinkPreviewsEnabledState(enabled);
          }

          // Discard invalid positions - database-only. Absent key means default
          // (enabled = discard); only an explicit '0'/'false' turns it off.
          if (settings.discardInvalidPositions !== undefined) {
            const enabled = !(settings.discardInvalidPositions === '0' || settings.discardInvalidPositions === 'false');
            setDiscardInvalidPositionsDisplay(enabled); // keep the display-filter mirror in sync (#4157)
            setDiscardInvalidPositionsState(enabled);
          }

          // No-index (issue #4202) - database-only. Absent key means default
          // (disabled); only an explicit '1'/'true' turns it on.
          if (settings.noIndexEnabled !== undefined) {
            const enabled = settings.noIndexEnabled === '1' || settings.noIndexEnabled === 'true';
            setNoIndexEnabledState(enabled);
          }

          // MeshCore channel-send auto-retry (#3979) - database-only. Absent key
          // means default (disabled); only an explicit '1'/'true' turns it on.
          if (settings.meshcoreChannelRetryEnabled !== undefined) {
            const enabled = settings.meshcoreChannelRetryEnabled === '1' || settings.meshcoreChannelRetryEnabled === 'true';
            setMeshcoreChannelRetryEnabledState(enabled);
          }

          // Solar monitoring settings - database-only, no localStorage persistence
          if (settings.solarMonitoringEnabled !== undefined) {
            const enabled = settings.solarMonitoringEnabled === '1' || settings.solarMonitoringEnabled === 'true';
            setSolarMonitoringEnabledState(enabled);
          }

          // Load custom tilesets (database-only, no localStorage)
          if (settings.customTilesets) {
            try {
              const tilesets = JSON.parse(settings.customTilesets);
              if (Array.isArray(tilesets)) {
                setCustomTilesets(tilesets);
                logger.debug(`✅ Loaded ${tilesets.length} custom tilesets`);
              }
            } catch (error) {
              logger.error('Failed to parse custom tilesets:', error);
            }
          }

          // Load custom tapback emojis (database-only, no localStorage)
          if (settings.customTapbackEmojis) {
            try {
              const emojis = JSON.parse(settings.customTapbackEmojis);
              if (Array.isArray(emojis) && emojis.length > 0) {
                setTapbackEmojisState(emojis);
                logger.debug(`✅ Loaded ${emojis.length} custom tapback emojis`);
              }
            } catch (error) {
              logger.error('Failed to parse custom tapback emojis:', error);
            }
          }

          // nodeHopsCalculation / nodeDimming* / hideIncompleteNodes are
          // applied above, inside the `if (sourceId)` block (#4412 Phase 3).

          logger.debug('✅ Settings loaded from server and applied to state');

          // Load user-specific map preferences (overrides global settings)
          try {
            const prefsResponse = await fetch(`${baseUrl}/api/user/map-preferences`, {
              credentials: 'include'
            });

            if (prefsResponse.ok) {
              const { preferences } = await prefsResponse.json();

              // User preferences override the global per-theme defaults.
              if (preferences && (preferences.mapTileset || preferences.mapTilesetLight || preferences.mapTilesetDark)) {
                const legacyTilesets = resolveLegacyMapTilesets(preferences.mapTileset);
                const nextLight = preferences.mapTilesetLight || legacyTilesets.light;
                const nextDark = preferences.mapTilesetDark || legacyTilesets.dark;
                setMapTilesetLightState(nextLight);
                setMapTilesetDarkState(nextDark);
                localStorage.setItem('mapTilesetLight', nextLight);
                localStorage.setItem('mapTilesetDark', nextDark);
                logger.debug(`✅ Loaded user map tileset preferences: light=${nextLight}, dark=${nextDark}`);
              }
              // If preferences is null (anonymous user), global setting is already loaded
            }
          } catch (error) {
            logger.debug('Failed to load user map preferences:', error);
            // Fall back to global setting (already loaded above)
          }
        } else {
          logger.error(`❌ Failed to fetch settings: ${response.status} ${response.statusText}`);
        }
      } catch (error) {
        logger.error('Failed to load settings from server:', error);
        // Fall back to localStorage values (already set in initial state)
      } finally {
        setIsLoading(false);
      }
    };

    void loadServerSettings();
  }, [baseUrl, sourceId]);

  // Load custom themes on mount
  React.useEffect(() => {
    void loadCustomThemes();
  }, [loadCustomThemes]);

  // Load map styles on mount (issue #4348)
  React.useEffect(() => {
    void loadMapStyles();
  }, [loadMapStyles]);

  React.useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const handleChange = (event: MediaQueryListEvent) => {
      setSystemIsDark(event.matches);
    };

    setSystemIsDark(mediaQuery.matches);
    mediaQuery.addEventListener('change', handleChange);
    return () => {
      mediaQuery.removeEventListener('change', handleChange);
    };
  }, []);

  React.useEffect(() => {
    applyAppearancePreferences(appearanceMode, darkTheme, lightTheme, systemIsDark);
  }, [appearanceMode, applyAppearancePreferences, darkTheme, lightTheme, systemIsDark]);

  React.useEffect(() => {
    localStorage.setItem('mapTileset', mapTileset);
  }, [mapTileset]);

  // Load mute preferences on mount and whenever the active source changes
  // (server-side, requires auth; #5487). A signed-out viewer would only get a
  // 401, so skip it; with no AuthProvider above (tests), keep loading.
  React.useEffect(() => {
    if (!muteViewerSignedIn) {
      setMutedChannels([]);
      setMutedDMs([]);
      return;
    }
    void loadMutePreferences();
  }, [loadMutePreferences, muteViewerSignedIn]);

  // Apply custom theme CSS when themes are loaded or theme changes
  React.useEffect(() => {
    logger.debug(`🔄 useEffect triggered - customThemes: ${customThemes.length}, theme: ${theme}`);
    if (customThemes.length > 0 && theme) {
      const isBuiltIn = BUILT_IN_THEMES.includes(theme as BuiltInTheme);
      logger.debug(`📝 useEffect - Is built-in: ${isBuiltIn}`);

      if (!isBuiltIn) {
        // Apply custom theme
        logger.debug(`🎨 useEffect - Applying custom theme: ${theme}`);
        applyCustomThemeCSS(theme);
      }
    }
  }, [customThemes, theme, applyCustomThemeCSS]);

  const value: SettingsContextType = React.useMemo(() => ({
    maxNodeAgeHours,
    nodeDetailsMaxAgeHours,
    inactiveNodeThresholdHours,
    inactiveNodeCheckIntervalMinutes,
    inactiveNodeCooldownHours,
    tracerouteIntervalMinutes,
    remoteLocalStatsIntervalMinutes,
    temperatureUnit,
    distanceUnit,
    positionHistoryLineStyle,
    telemetryVisualizationHours,
    favoriteTelemetryStorageDays,
    telemetryRetentionDays,
    preferredSortField,
    preferredSortDirection,
    preferredDashboardSortOption,
    timeFormat,
    dateFormat,
    mapTileset,
    mapTilesetLight,
    mapTilesetDark,
    cartoApiKey,
    activeMapTilesetMode,
    overlayScheme,
    overlayColors,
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
    theme,
    appearanceMode,
    darkTheme,
    lightTheme,
    language,
    customThemes,
    customTilesets,
    isLoadingThemes,
    mapStyles,
    activeStyleId,
    activeStyleJson,
    setActiveMapStyleId,
    loadMapStyles,
    linkPreviewsEnabled,
    discardInvalidPositions,
    noIndexEnabled,
    meshcoreChannelRetryEnabled,
    solarMonitoringEnabled,
    enableAudioNotifications,
    nodeDimmingEnabled,
    nodeDimmingStartHours,
    nodeDimmingMinOpacity,
    nodeHopsCalculation,
    hideIncompleteNodes,
    showIncompleteNodes: !hideIncompleteNodes,
    tapbackEmojis,
    temporaryTileset,
    setTemporaryTileset,
    isLoading,
    setMaxNodeAgeHours,
    setNodeDetailsMaxAgeHours,
    setInactiveNodeThresholdHours,
    setInactiveNodeCheckIntervalMinutes,
    setInactiveNodeCooldownHours,
    setTracerouteIntervalMinutes,
    setRemoteLocalStatsIntervalMinutes,
    setTemperatureUnit,
    setDistanceUnit,
    setPositionHistoryLineStyle,
    setTelemetryVisualizationHours,
    setFavoriteTelemetryStorageDays,
    setTelemetryRetentionDays,
    setPreferredSortField,
    setPreferredSortDirection,
    setPreferredDashboardSortOption,
    setTimeFormat,
    setDateFormat,
    setMapTileset,
    setMapTilesets,
    setMapPinStyle,
    setMapPinColorMode,
    setNodeListStyle,
    setIconStyle,
    setNeighborInfoMinZoom,
    setDefaultMapCenterLat,
    setDefaultMapCenterLon,
    setDefaultMapCenterZoom,
    setMapCenterTargetZoom,
    setMapZoomGateThreshold,
    setMapClusteringEnabled,
    setDefaultLandingPage,
    setTheme,
    setAppearanceMode,
    setDarkTheme,
    setLightTheme,
    setLanguage,
    loadCustomThemes,
    addCustomTileset,
    updateCustomTileset,
    deleteCustomTileset,
    setLinkPreviewsEnabled,
    setDiscardInvalidPositions,
    setNoIndexEnabled,
    setMeshcoreChannelRetryEnabled,
    setSolarMonitoringEnabled,
    setEnableAudioNotifications,
    mutedChannels,
    mutedDMs,
    muteChannel,
    unmuteChannel,
    muteDM,
    unmuteDM,
    isChannelMuted,
    isDMMuted,
    setNodeDimmingEnabled,
    setNodeDimmingStartHours,
    setNodeDimmingMinOpacity,
    setNodeHopsCalculation,
    setHideIncompleteNodes,
    setTapbackEmojis,
  }), [
    maxNodeAgeHours,
    nodeDetailsMaxAgeHours,
    inactiveNodeThresholdHours,
    inactiveNodeCheckIntervalMinutes,
    inactiveNodeCooldownHours,
    tracerouteIntervalMinutes,
    remoteLocalStatsIntervalMinutes,
    temperatureUnit,
    distanceUnit,
    positionHistoryLineStyle,
    telemetryVisualizationHours,
    favoriteTelemetryStorageDays,
    telemetryRetentionDays,
    preferredSortField,
    preferredSortDirection,
    preferredDashboardSortOption,
    timeFormat,
    dateFormat,
    mapTileset,
    mapTilesetLight,
    mapTilesetDark,
    cartoApiKey,
    activeMapTilesetMode,
    overlayScheme,
    overlayColors,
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
    theme,
    appearanceMode,
    darkTheme,
    lightTheme,
    language,
    customThemes,
    customTilesets,
    isLoadingThemes,
    mapStyles,
    activeStyleId,
    activeStyleJson,
    setActiveMapStyleId,
    loadMapStyles,
    linkPreviewsEnabled,
    discardInvalidPositions,
    noIndexEnabled,
    meshcoreChannelRetryEnabled,
    solarMonitoringEnabled,
    enableAudioNotifications,
    nodeDimmingEnabled,
    nodeDimmingStartHours,
    nodeDimmingMinOpacity,
    nodeHopsCalculation,
    hideIncompleteNodes,
    tapbackEmojis,
    temporaryTileset,
    setTemporaryTileset,
    isLoading,
    setMaxNodeAgeHours,
    setNodeDetailsMaxAgeHours,
    setInactiveNodeThresholdHours,
    setInactiveNodeCheckIntervalMinutes,
    setInactiveNodeCooldownHours,
    setTracerouteIntervalMinutes,
    setRemoteLocalStatsIntervalMinutes,
    setTemperatureUnit,
    setDistanceUnit,
    setPositionHistoryLineStyle,
    setTelemetryVisualizationHours,
    setFavoriteTelemetryStorageDays,
    setTelemetryRetentionDays,
    setPreferredSortField,
    setPreferredSortDirection,
    setPreferredDashboardSortOption,
    setTimeFormat,
    setDateFormat,
    setMapTileset,
    setMapTilesets,
    setMapPinStyle,
    setMapPinColorMode,
    setNodeListStyle,
    setIconStyle,
    setNeighborInfoMinZoom,
    setDefaultMapCenterLat,
    setDefaultMapCenterLon,
    setDefaultMapCenterZoom,
    setMapCenterTargetZoom,
    setMapZoomGateThreshold,
    setMapClusteringEnabled,
    setDefaultLandingPage,
    setTheme,
    setAppearanceMode,
    setDarkTheme,
    setLightTheme,
    setLanguage,
    loadCustomThemes,
    addCustomTileset,
    updateCustomTileset,
    deleteCustomTileset,
    setLinkPreviewsEnabled,
    setDiscardInvalidPositions,
    setNoIndexEnabled,
    setMeshcoreChannelRetryEnabled,
    setSolarMonitoringEnabled,
    setEnableAudioNotifications,
    mutedChannels,
    mutedDMs,
    muteChannel,
    unmuteChannel,
    muteDM,
    unmuteDM,
    isChannelMuted,
    isDMMuted,
    setNodeDimmingEnabled,
    setNodeDimmingStartHours,
    setNodeDimmingMinOpacity,
    setNodeHopsCalculation,
    setHideIncompleteNodes,
    setTapbackEmojis,
  ]);

  return (
    <IconStyleProvider value={iconStyle}>
      <SettingsContext.Provider value={value}>
        {children}
      </SettingsContext.Provider>
    </IconStyleProvider>
  );
};

export const useSettings = (): SettingsContextType => {
  const context = useContext(SettingsContext);
  if (context === undefined) {
    throw new Error('useSettings must be used within a SettingsProvider');
  }
  return context;
};

/**
 * The active node-list coloring style (#4880), defaulting to `'monochrome'` when
 * read outside a SettingsProvider (e.g. isolated component tests / storybook).
 * Presentation-only, so a missing provider degrades to the pre-existing look
 * rather than throwing.
 */
// eslint-disable-next-line react-refresh/only-export-components -- #4880 hook export, consistent with the sibling useSettings/useMapSettings hooks in this file
export const useNodeListStyle = (): NodeListStyle => {
  return useContext(SettingsContext)?.nodeListStyle ?? 'monochrome';
};

/**
 * Non-throwing variant: returns the settings context, or `undefined` when no
 * SettingsProvider is in scope. Use this in widely-reused leaf components (e.g.
 * LinkPreview) that may render in trees without a provider — they can fall back
 * to a sensible default rather than crashing the whole view.
 */
export const useSettingsOptional = (): SettingsContextType | undefined => {
  return useContext(SettingsContext);
};

// Domain-specific hooks for cleaner imports and focused APIs

export const useDisplaySettings = () => {
  const s = useSettings();
  return {
    temperatureUnit: s.temperatureUnit, setTemperatureUnit: s.setTemperatureUnit,
    distanceUnit: s.distanceUnit, setDistanceUnit: s.setDistanceUnit,
    timeFormat: s.timeFormat, setTimeFormat: s.setTimeFormat,
    dateFormat: s.dateFormat, setDateFormat: s.setDateFormat,
    language: s.language, setLanguage: s.setLanguage,
    theme: s.theme, setTheme: s.setTheme,
    appearanceMode: s.appearanceMode, setAppearanceMode: s.setAppearanceMode,
    darkTheme: s.darkTheme, setDarkTheme: s.setDarkTheme,
    lightTheme: s.lightTheme, setLightTheme: s.setLightTheme,
    customThemes: s.customThemes, isLoadingThemes: s.isLoadingThemes, loadCustomThemes: s.loadCustomThemes,
  };
};

export const useMapSettings = () => {
  const s = useSettings();
  return {
    mapTileset: s.mapTileset, setMapTileset: s.setMapTileset,
    mapTilesetLight: s.mapTilesetLight, mapTilesetDark: s.mapTilesetDark,
    setMapTilesets: s.setMapTilesets,
    activeMapTilesetMode: s.activeMapTilesetMode,
    mapPinStyle: s.mapPinStyle, setMapPinStyle: s.setMapPinStyle,
    mapPinColorMode: s.mapPinColorMode, setMapPinColorMode: s.setMapPinColorMode,
    nodeListStyle: s.nodeListStyle, setNodeListStyle: s.setNodeListStyle,
    iconStyle: s.iconStyle, setIconStyle: s.setIconStyle,
    neighborInfoMinZoom: s.neighborInfoMinZoom, setNeighborInfoMinZoom: s.setNeighborInfoMinZoom,
    overlayScheme: s.overlayScheme, overlayColors: s.overlayColors,
    customTilesets: s.customTilesets,
    addCustomTileset: s.addCustomTileset, updateCustomTileset: s.updateCustomTileset, deleteCustomTileset: s.deleteCustomTileset,
    positionHistoryLineStyle: s.positionHistoryLineStyle, setPositionHistoryLineStyle: s.setPositionHistoryLineStyle,
    temporaryTileset: s.temporaryTileset, setTemporaryTileset: s.setTemporaryTileset,
    mapStyles: s.mapStyles, activeStyleId: s.activeStyleId, activeStyleJson: s.activeStyleJson,
    setActiveMapStyleId: s.setActiveMapStyleId, loadMapStyles: s.loadMapStyles,
  };
};

export const useNodeSettings = () => {
  const s = useSettings();
  return {
    maxNodeAgeHours: s.maxNodeAgeHours, setMaxNodeAgeHours: s.setMaxNodeAgeHours,
    nodeDetailsMaxAgeHours: s.nodeDetailsMaxAgeHours, setNodeDetailsMaxAgeHours: s.setNodeDetailsMaxAgeHours,
    inactiveNodeThresholdHours: s.inactiveNodeThresholdHours, setInactiveNodeThresholdHours: s.setInactiveNodeThresholdHours,
    inactiveNodeCheckIntervalMinutes: s.inactiveNodeCheckIntervalMinutes, setInactiveNodeCheckIntervalMinutes: s.setInactiveNodeCheckIntervalMinutes,
    inactiveNodeCooldownHours: s.inactiveNodeCooldownHours, setInactiveNodeCooldownHours: s.setInactiveNodeCooldownHours,
    preferredSortField: s.preferredSortField, setPreferredSortField: s.setPreferredSortField,
    preferredSortDirection: s.preferredSortDirection, setPreferredSortDirection: s.setPreferredSortDirection,
    nodeDimmingEnabled: s.nodeDimmingEnabled, setNodeDimmingEnabled: s.setNodeDimmingEnabled,
    nodeDimmingStartHours: s.nodeDimmingStartHours, setNodeDimmingStartHours: s.setNodeDimmingStartHours,
    nodeDimmingMinOpacity: s.nodeDimmingMinOpacity, setNodeDimmingMinOpacity: s.setNodeDimmingMinOpacity,
    nodeHopsCalculation: s.nodeHopsCalculation, setNodeHopsCalculation: s.setNodeHopsCalculation,
  };
};

export const useTelemetrySettings = () => {
  const s = useSettings();
  return {
    telemetryVisualizationHours: s.telemetryVisualizationHours, setTelemetryVisualizationHours: s.setTelemetryVisualizationHours,
    favoriteTelemetryStorageDays: s.favoriteTelemetryStorageDays, setFavoriteTelemetryStorageDays: s.setFavoriteTelemetryStorageDays,
    telemetryRetentionDays: s.telemetryRetentionDays, setTelemetryRetentionDays: s.setTelemetryRetentionDays,
  };
};

export const useSolarSettings = () => {
  const s = useSettings();
  return {
    solarMonitoringEnabled: s.solarMonitoringEnabled, setSolarMonitoringEnabled: s.setSolarMonitoringEnabled,
  };
};

/**
 * Channel mute state for a view that may render outside a SettingsProvider
 * (component tests, embeds). Returns null there instead of throwing, so the
 * caller treats every channel as unmuted. MeshCore uses this (#5487).
 */
// eslint-disable-next-line react-refresh/only-export-components -- #5487 this file already exports its read hooks beside the provider; this optional variant follows the same shape
export const useOptionalChannelMuteSettings = () => {
  const context = useContext(SettingsContext);
  if (context === undefined) return null;
  return {
    mutedChannels: context.mutedChannels,
    isChannelMuted: context.isChannelMuted,
    muteChannel: context.muteChannel,
    unmuteChannel: context.unmuteChannel,
  };
};

/**
 * Channel + DM mute state for a view that may render outside a SettingsProvider.
 * Null there. MeshCore DMs and rooms key by canonical public key in `mutedDMs`
 * (#6261); channels keep using the numeric-index API.
 */
// eslint-disable-next-line react-refresh/only-export-components -- #6261 same shape as useOptionalChannelMuteSettings above
export const useOptionalMuteSettings = () => {
  const context = useContext(SettingsContext);
  if (context === undefined) return null;
  return {
    enableAudioNotifications: context.enableAudioNotifications,
    setEnableAudioNotifications: context.setEnableAudioNotifications,
    isChannelMuted: context.isChannelMuted,
    muteChannel: context.muteChannel,
    unmuteChannel: context.unmuteChannel,
    mutedDMs: context.mutedDMs,
    isDMMuted: context.isDMMuted,
    muteDM: context.muteDM,
    unmuteDM: context.unmuteDM,
  };
};

export const useNotificationMuteSettings = () => {
  const s = useSettings();
  return {
    mutedChannels: s.mutedChannels,
    mutedDMs: s.mutedDMs,
    muteChannel: s.muteChannel,
    unmuteChannel: s.unmuteChannel,
    muteDM: s.muteDM,
    unmuteDM: s.unmuteDM,
    isChannelMuted: s.isChannelMuted,
    isDMMuted: s.isDMMuted,
  };
};
