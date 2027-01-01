/**
 * The device settings categories (spec §6 P5, Task 5.2): one entry per page of
 * a device's settings, and the map from today's `#config-*` / `#settings-*`
 * section ids to them, so every control a power user finds today has exactly
 * one page (spec §2).
 *
 * - On the radio (`scope: 'radio'`): a Meshtastic radio's Device
 *   Configuration, gated as App's Configuration tab (`configuration:read`).
 *   Device ›, Modules › and Maintenance › are groups with an index page.
 * - In MeshMonitor (`scope: 'meshmonitor'`): the source's Settings tab and
 *   Notifications, gated as `settingsNavItems(mode: 'source')` and App's tabs.
 *
 * Every page is built on the row kit (Tasks 5.3–5.8, `categories/`) but
 * Modules › MQTT, which keeps today's section (`ClassicCategories`, Ruling 5.6),
 * and Send over MQTT (no radio), today's self-saving section as-is (#4305).
 * The In MeshMonitor pages save as you go (Task 5.8, useAutosaveSetting).
 *
 * A remote target (Task 5.9, `?node=`) shows only `remote` categories: those
 * today's Admin Commands reads and sends for a remote node, the Danger zone,
 * and the two remote-only pages (Node management, Remote console).
 *
 * A MeshCore device (Tasks 7.3, 7.4): On the radio holds today's Device
 * Configuration (configuration:read) split into pages, a local repeater adding
 * Adverts & forwarding and Clock; In MeshMonitor holds today's Settings tab
 * (settings:read). Which pages a device has follows today's sections, by role
 * (`GateCtx.meshcore`, the device the frame reads). Its remote targets are a
 * repeater's or room server's Settings (with the access list) and Console,
 * behind today's `remote_admin:write`; Console is also the local radio's serial
 * console. A MeshCore id may repeat a Meshtastic one (`channels`): ids are
 * unique per device type, and `categoryById` gives the first.
 */
import { lazy, type ComponentType, type LazyExoticComponent } from 'react';
import type { TFunction } from 'i18next';
import type { useAuth } from '../../contexts/AuthContext';
import type { ConfigSaveSection } from '../../hooks/deviceConfig/useDeviceConfigSaves';
import type { DeviceConfigState } from '../../hooks/deviceConfig/useDeviceConfigState';
import { configurationNavItems, settingsNavItems } from '../../components/search/configSections';
import { isCoverageMqttSourceType } from '../../utils/coverage';

/** The device types the settings frame serves (Classic serves them with App), MeshCore (Tasks 7.3, 7.4) and Reticulum (Task 7.6). */
export type SourceType = 'meshtastic_tcp' | 'mqtt_broker' | 'mqtt_bridge' | 'meshcore' | 'reticulum';

export interface GateCtx {
  sourceId: string;
  sourceType: string;
  isAdmin: boolean;
  isAuthenticated: boolean;
  /** `/api/health` says OTA firmware updates are on. */
  firmwareOtaEnabled: boolean;
  /** Settings configure a remote node (Task 5.9). */
  remote?: boolean;
  hasPermission: ReturnType<typeof useAuth>['hasPermission'];
  /** A MeshCore device's role, as its status reports it; unknown reads as a Companion. */
  meshcore?: MeshCoreDeviceFacts;
  /** A Reticulum device's configured mode (its source config; the server's default is attach). */
  reticulum?: ReticulumDeviceFacts;
}

/** What a Reticulum device's pages depend on: RNode radio exists in own mode only (today's showRadio). */
export interface ReticulumDeviceFacts {
  mode?: string;
}

/** A Reticulum source's mode from its config; the server reads a missing or unknown one as attach. */
export function reticulumFacts(config: Record<string, unknown> | undefined): ReticulumDeviceFacts {
  const mode = config?.mode;
  return { mode: mode === 'own' || mode === 'tcp_peer' ? mode : 'attach' };
}

/** What a MeshCore device's pages depend on: `deviceType` (status) and the local node's `advType`. */
export interface MeshCoreDeviceFacts {
  deviceType?: number;
  advType?: number;
}

export type CategoryTarget = { kind: 'local' } | { kind: 'remote'; nodeNum: number };

export type CategoryProps = { sourceId: string; target: CategoryTarget; readOnly: boolean; /** The path after the category, for its own deeper pages. */ sub?: string };

export type CategoryDef = {
  id: string;
  scope: 'radio' | 'meshmonitor';
  group?: 'device' | 'modules' | 'maintenance';
  labelKey: string;
  sourceTypes: SourceType[];
  gate?: (ctx: GateCtx) => boolean;
  saveSection?: ConfigSaveSection;
  /** Offered on a remote target ('yes'), or only there ('only'). */
  remote?: 'yes' | 'only';
  component: LazyExoticComponent<ComponentType<CategoryProps>>;
};

export type CategoryGroup = NonNullable<CategoryDef['group']>;
export const GROUPS: readonly CategoryGroup[] = ['device', 'modules', 'maintenance'];

// Modules › MQTT keeps today's section (Ruling 5.6).
const mqttModule = lazy(() => import('./ClassicCategories.tsx').then((m) => ({ default: m.MqttCategory as ComponentType<CategoryProps> })));

export const RADIO: SourceType[] = ['meshtastic_tcp'];
const ALL: SourceType[] = ['meshtastic_tcp', 'mqtt_broker', 'mqtt_bridge'];

const canReadConfig = (c: GateCtx) => c.hasPermission('configuration', 'read', { sourceId: c.sourceId });
// The Settings tab's gate (canOpenSourceSettings); its bridge exception opens only the bridge setup, which has its own gate.
const canReadSettings = (c: GateCtx) => c.hasPermission('settings', 'read', { anySource: true });
/** Signed in, with messages read on this source: what `/api/push/preferences?sourceId=` asks. */
const canReadNotifications = (c: GateCtx) => c.isAuthenticated && c.hasPermission('messages', 'read', { sourceId: c.sourceId });

const radio = (
  id: string,
  labelKey: string,
  component: CategoryDef['component'],
  extra: Partial<Pick<CategoryDef, 'group' | 'saveSection' | 'gate' | 'remote'>> = {},
): CategoryDef => ({
  id,
  scope: 'radio',
  labelKey,
  sourceTypes: RADIO,
  component,
  ...extra,
  gate: (c) => canReadConfig(c) && (extra.gate?.(c) ?? true),
});

// One chunk for every module page; each reads its module from the category id.
const moduleCategory = lazy(() => import('./categories/ModuleCategory.tsx'));
// Today's Admin Commands reads and sends these modules on a remote node.
const REMOTE_MODULES = new Set(['mqtt', 'neighbor', 'telemetry', 'statusmessage', 'trafficmanagement', 'meshbeacon', 'tak']);
const mod = (name: string, labelKey: string, saveSection: ConfigSaveSection, component: CategoryDef['component'] = moduleCategory) =>
  radio(`modules/${name}`, labelKey, component, { group: 'modules', saveSection, remote: REMOTE_MODULES.has(name) ? 'yes' : undefined });

const meshmonitor = (
  id: string,
  labelKey: string,
  component: CategoryDef['component'],
  extra: Partial<Pick<CategoryDef, 'sourceTypes' | 'gate'>> = {},
): CategoryDef => ({
  id,
  scope: 'meshmonitor',
  labelKey,
  sourceTypes: ALL,
  component,
  ...extra,
  gate: extra.gate ?? canReadSettings,
});

const meshcoreRemote = (id: string, labelKey: string, component: CategoryDef['component']): CategoryDef => ({
  id,
  scope: 'radio',
  labelKey,
  sourceTypes: ['meshcore'],
  remote: 'only',
  component,
  gate: (c) => c.hasPermission('remote_admin', 'write', { sourceId: c.sourceId }),
});

// A MeshCore device's role (MeshCoreConfigurationView): Companion 1, Repeater 2, Room server 3.
// An unknown role (a device whose settings were not opened yet) offers only the pages every role has.
const mcCompanion = (c: GateCtx) => c.meshcore?.deviceType === 1;
const mcRepeater = (c: GateCtx) => c.meshcore?.deviceType === 2 || c.meshcore?.advType === 2;
// Channels and the Observer: not on a repeater or room server (today's notCompanionOnlyDevice).
const mcNotCompanionOnly = (c: GateCtx) => !!c.meshcore && ![2, 3].includes(c.meshcore.advType ?? 1);
const mcConfigRead = (c: GateCtx) => c.hasPermission('configuration', 'read', { sourceId: c.sourceId });
const mcSettingsRead = (c: GateCtx) => c.hasPermission('settings', 'read', { sourceId: c.sourceId });
const mcPage = (lazyPage: () => Promise<unknown>, name: string) =>
  lazy(() => lazyPage().then((m) => ({ default: (m as Record<string, ComponentType<CategoryProps>>)[name] })));
const mcRadioPages = () => import('../meshcore/settings/DeviceCategories.tsx');
const mcCompanionPages = () => import('../meshcore/settings/CompanionCategories.tsx');
const mcRepeaterPages = () => import('../meshcore/settings/RepeaterCategories.tsx');
const mcMeshMonitor = () => import('../meshcore/settings/MeshMonitorCategories.tsx');

/** A MeshCore page of today's Device Configuration (configuration:read on this source), and `when` its section shows today. */
const mcRadio = (id: string, labelKey: string, component: CategoryDef['component'], when?: (c: GateCtx) => boolean): CategoryDef => ({
  id,
  scope: 'radio',
  labelKey,
  sourceTypes: ['meshcore'],
  component,
  gate: (c) => mcConfigRead(c) && (when?.(c) ?? true),
});

/** A MeshCore page of today's Settings tab (settings:read on this source). */
const mcSettings = (id: string, labelKey: string, component: CategoryDef['component'], gate: (c: GateCtx) => boolean = mcSettingsRead): CategoryDef => ({
  id,
  scope: 'meshmonitor',
  labelKey,
  sourceTypes: ['meshcore'],
  component,
  gate,
});

/** Every MeshCore page, in list order (board 8-08's sidebar). */
export const MESHCORE_CATEGORIES: CategoryDef[] = [
  mcRadio('name', 'meshcore.config.name_label', mcPage(mcRadioPages, 'NameCategory')),
  mcRadio('location', 'workspace.meshcore.settings.location', mcPage(mcRadioPages, 'LocationCategory')),
  mcRadio('radio', 'workspace.meshcore.settings.radio', lazy(() => import('../meshcore/settings/RadioCategory.tsx'))),
  mcRadio('tx-power', 'workspace.meshcore.settings.tx_power', mcPage(mcRadioPages, 'TxPowerCategory')),
  mcRadio('telemetry', 'meshcore.config.telemetry', mcPage(mcRadioPages, 'TelemetryCategory')),
  // A local repeater's own settings, read over its serial CLI (#6255).
  mcRadio('adverts', 'meshcore.repeater.adverts_title', mcPage(mcRepeaterPages, 'RepeaterAdvertsCategory'), mcRepeater),
  mcRadio('access', 'workspace.meshcore.settings.access', mcPage(mcRepeaterPages, 'RepeaterAccessCategory'), mcRepeater),
  mcRadio('clock', 'meshcore.repeater.clock_title', mcPage(mcRepeaterPages, 'RepeaterClockCategory'), mcRepeater),
  mcRadio('path-scope', 'workspace.meshcore.settings.path_scope', mcPage(mcCompanionPages, 'PathScopeCategory'), mcCompanion),
  mcRadio('sender-names', 'workspace.meshcore.settings.sender_names', mcPage(mcCompanionPages, 'SenderNamesCategory'), mcCompanion),
  mcRadio('channels', 'meshcore.channels.title', lazy(() => import('../meshcore/settings/ChannelsCategory.tsx')), mcNotCompanionOnly),
  // Today's device actions also show on Settings for a viewer without configuration:read.
  { ...mcRadio('contacts', 'workspace.meshcore.settings.contacts', mcPage(mcCompanionPages, 'ContactsCategory')), gate: (c) => mcConfigRead(c) || mcSettingsRead(c) },
  mcRadio('observer', 'meshcore.observer.title', lazy(() => import('../meshcore/settings/ObserverCategory.tsx')), mcNotCompanionOnly),
  // This radio's serial console (configuration:write, today's showConsole), or a remote target's (remote_admin:write, Task 7.3).
  {
    ...mcRadio('console', 'workspace.meshcore.tab_console', lazy(() => import('../meshcore/settings/ConsoleCategory.tsx'))),
    remote: 'yes',
    gate: (c) =>
      c.remote
        ? c.hasPermission('remote_admin', 'write', { sourceId: c.sourceId })
        : c.hasPermission('configuration', 'write', { sourceId: c.sourceId }),
  },
  mcRadio('maintenance', 'workspace.settings.group.maintenance', lazy(() => import('../meshcore/settings/MaintenanceCategory.tsx'))),
  mcSettings('connection', 'meshcore.connection', mcPage(mcMeshMonitor, 'ConnectionCategory')),
  mcSettings('receive-only', 'workspace.meshcore.settings.receive_only', mcPage(mcMeshMonitor, 'ReceiveOnlyCategory')),
  mcSettings('reactions', 'workspace.meshcore.settings.reactions', mcPage(mcMeshMonitor, 'ReactionsCategory')),
  mcSettings('required-repeaters', 'workspace.meshcore.settings.required_repeaters', mcPage(mcMeshMonitor, 'RequiredRepeatersCategory')),
  // Its URL is readable only with settings:write (#7015).
  mcSettings('corescope', 'workspace.meshcore.settings.corescope', mcPage(mcMeshMonitor, 'CoreScopeCategory'), (c) => c.hasPermission('settings', 'write', { sourceId: c.sourceId })),
  // Today's saved regions show on a Companion only (MeshCoreSettingsView).
  mcSettings('regions', 'workspace.meshcore.settings.regions', mcPage(mcMeshMonitor, 'RegionsCategory'), (c) => mcSettingsRead(c) && mcCompanion(c)),
  mcSettings('display', 'workspace.meshcore.settings.display', lazy(() => import('../meshcore/settings/DisplayCategory.tsx'))),
  mcSettings('filters', 'workspace.meshcore.settings.filters', lazy(() => import('../meshcore/settings/FiltersCategory.tsx'))),
  // Gated as the other families' Notifications (signed in, messages:read here), not on settings:read.
  mcSettings('notifications', 'nav.notifications', mcPage(mcMeshMonitor, 'NotificationsCategory'), canReadNotifications),
];

/**
 * A Reticulum device's pages (Task 7.6, boards 9-06, 9-07, 9-13): today's
 * Configuration view split in two, behind its `configuration:read`. RNode
 * radio shows in own mode only, as today. Its In MeshMonitor group is one
 * link to Global Settings (today's Settings view), drawn by SettingsList.
 */
const rnsPage = (id: string, labelKey: string, component: CategoryDef['component'], when?: (c: GateCtx) => boolean): CategoryDef => ({
  id,
  scope: 'radio',
  labelKey,
  sourceTypes: ['reticulum'],
  component,
  gate: (c) => canReadConfig(c) && (when?.(c) ?? true),
});

export const RETICULUM_CATEGORIES: CategoryDef[] = [
  rnsPage('lxmf-identity', 'workspace.reticulum.settings.identity', lazy(() => import('../reticulum/settings/IdentityCategory.tsx'))),
  rnsPage('rnode', 'workspace.reticulum.settings.rnode', lazy(() => import('../reticulum/settings/RNodeCategory.tsx')), (c) => c.reticulum?.mode === 'own'),
  // Today's Notifications view for this source (signed-in users), beside the Global Settings link.
  meshmonitor('notifications', 'nav.notifications', lazy(() => import('./categories/NotificationsCategory.tsx')), {
    sourceTypes: ['reticulum'],
    gate: canReadNotifications,
  }),
  // Today's blocked list (#6743), read with messages:read on this source, as its route.
  meshmonitor('blocked', 'reticulum.block.list_title', lazy(() => import('../reticulum/settings/BlockedCategory.tsx')), {
    sourceTypes: ['reticulum'],
    gate: (c) => c.hasPermission('messages', 'read', { sourceId: c.sourceId }),
  }),
];

export const CATEGORIES: CategoryDef[] = [
  radio('identity', 'configuration.node_identity', lazy(() => import('./categories/IdentityCategory.tsx')), { saveSection: 'owner', remote: 'yes' }),
  radio('lora', 'workspace.settings.label.lora', lazy(() => import('./LoraCategory.tsx')), { saveSection: 'lora', remote: 'yes' }),
  radio('channels', 'channels.title', lazy(() => import('./categories/ChannelsCategory.tsx')), { remote: 'yes' }),
  radio('security', 'security_config.title', lazy(() => import('./categories/SecurityCategory.tsx')), { saveSection: 'security', remote: 'yes' }),
  radio('device/device', 'workspace.settings.label.device', lazy(() => import('./categories/DeviceCategory.tsx')), { group: 'device', saveSection: 'device', remote: 'yes' }),
  radio('device/position', 'workspace.settings.label.position', lazy(() => import('./categories/PositionCategory.tsx')), { group: 'device', saveSection: 'position', remote: 'yes' }),
  radio('device/power', 'workspace.settings.label.power', lazy(() => import('./categories/PowerCategory.tsx')), { group: 'device', saveSection: 'power' }),
  radio('device/display', 'workspace.settings.label.display', lazy(() => import('./categories/DisplayCategory.tsx')), { group: 'device', saveSection: 'display' }),
  radio('device/network', 'workspace.settings.label.network', lazy(() => import('./categories/NetworkCategory.tsx')), { group: 'device', saveSection: 'network', remote: 'yes' }),
  // Modules, A–Z by their English label (the index sorts by the shown label).
  mod('ambientlighting', 'ambientlighting_config.title', 'ambientlighting'),
  mod('audio', 'audio_config.title', 'audio'),
  mod('cannedmsg', 'cannedmsg_config.title', 'cannedmsg'),
  mod('detectionsensor', 'detectionsensor_config.title', 'detectionsensor'),
  mod('extnotif', 'extnotif_config.title', 'extnotif'),
  mod('meshbeacon', 'workspace.settings.label.meshbeacon', 'meshbeacon'),
  mod('mqtt', 'workspace.settings.label.mqtt', 'mqtt', mqttModule),
  mod('neighbor', 'workspace.settings.label.neighbor', 'neighborinfo'),
  mod('paxcounter', 'paxcounter_config.title', 'paxcounter'),
  mod('rangetest', 'rangetest_config.title', 'rangetest'),
  mod('remotehardware', 'workspace.settings.label.remotehardware', 'remotehardware'),
  mod('serial', 'serial_config.title', 'serial'),
  mod('statusmessage', 'workspace.settings.label.statusmessage', 'statusmessage'),
  mod('storeforward', 'storeforward_config.title', 'storeforward'),
  mod('tak', 'tak_config.title', 'tak'),
  mod('telemetry', 'workspace.settings.label.module_telemetry', 'telemetry'),
  mod('trafficmanagement', 'trafficmanagement_config.title', 'trafficmanagement'),
  radio('maintenance/backup', 'config.backup_management', lazy(() => import('./categories/BackupCategory.tsx')), { group: 'maintenance' }),
  // Today's gate: an admin, on an install with OTA updates on (ConfigurationTab showFirmware).
  radio('maintenance/firmware', 'firmware.title', lazy(() => import('./categories/FirmwareCategory.tsx')), {
    group: 'maintenance',
    gate: (c) => c.isAdmin && c.firmwareOtaEnabled,
  }),
  // Remote only (Task 5.9): admins, as today's admin routes.
  radio('node-management', 'workspace.settings.remote.node_management', lazy(() => import('./remote/NodeManagementCategory.tsx')), {
    remote: 'only',
    gate: (c) => c.isAdmin,
  }),
  radio('remote-console', 'workspace.settings.remote.console', lazy(() => import('./remote/RemoteConsoleCategory.tsx')), {
    remote: 'only',
    gate: (c) => c.isAdmin,
  }),
  // MeshCore remote targets (Task 7.3), gated as today's remote console (`remote_admin:write` on this source).
  meshcoreRemote('node-settings', 'meshcore.repeater.remote_title', lazy(() => import('../meshcore/remote/RepeaterSettingsCategory.tsx'))),
  radio('maintenance/danger', 'config.danger_zone', lazy(() => import('./categories/DangerCategory.tsx')), { group: 'maintenance', remote: 'yes' }),

  // The bridge setup reads `sources` (#5683 follow-up): its own grant, not the Settings tab's.
  meshmonitor('mqtt-bridge', 'mqtt_bridge_config.title', lazy(() => import('./categories/MqttBridgeCategory.tsx')), {
    sourceTypes: ['mqtt_bridge'],
    gate: (c) => c.hasPermission('sources', 'read'),
  }),
  meshmonitor('node-display', 'settings.node_display', lazy(() => import('./categories/NodeDisplayCategory.tsx'))),
  meshmonitor('telemetry', 'settings.telemetry', lazy(() => import('./categories/TelemetryCategory.tsx'))),
  // App's Notifications tab is open to every signed-in user; its Audio row keeps the Settings tab's gate.
  meshmonitor('notifications', 'nav.notifications', lazy(() => import('./categories/NotificationsCategory.tsx')), { gate: canReadNotifications }),
  meshmonitor('packet-monitor', 'settings.packet_monitor', lazy(() => import('./categories/PacketMonitorCategory.tsx'))),
  // Its routes check this source's `configuration`; today a viewer without Settings finds it in Configuration instead.
  meshmonitor('pki-dm', 'workspace.settings.label.pki_dm', lazy(() => import('./categories/PkiDmCategory.tsx')), { sourceTypes: RADIO, gate: canReadConfig }),
  meshmonitor('reliable-pki', 'settings.reliable_pki.title', lazy(() => import('./categories/ReliablePkiCategory.tsx')), { sourceTypes: RADIO }),
  meshmonitor('data', 'workspace.settings.label.data', lazy(() => import('./categories/DataCategory.tsx'))),
  meshmonitor('coverage-recording', 'settings.coverage_mqtt_section', lazy(() => import('./categories/CoverageRecordingCategory.tsx')), {
    sourceTypes: ['mqtt_broker', 'mqtt_bridge'],
    gate: (c) =>
      canReadSettings(c) && isCoverageMqttSourceType(c.sourceType) && c.hasPermission('settings', 'write', { sourceId: c.sourceId }),
  }),
  // Classic's MQTT-consent source types are exactly this list's (Meshtastic radio, broker, bridge).
  meshmonitor('anonymous-viewers', 'settings.anon_mqtt_consent.title', lazy(() => import('./categories/AnonymousViewersCategory.tsx')), {
    gate: (c) => canReadSettings(c) && c.hasPermission('settings', 'write', { sourceId: c.sourceId }),
  }),
  // Classic's section as-is, last as in Classic (#4305); writes need `sources` write, which the section checks.
  // Its status read needs `messages` read on this source.
  meshmonitor('mqtt-native-send', 'settings.mqtt_native.title', lazy(() => import('./categories/MqttNativeSendCategory.tsx')), {
    sourceTypes: ['mqtt_broker', 'mqtt_bridge'],
    gate: (c) => c.hasPermission('sources', 'read') && c.hasPermission('messages', 'read', { sourceId: c.sourceId }),
  }),
  ...MESHCORE_CATEGORIES,
  ...RETICULUM_CATEGORIES,
];

/**
 * Today's section ids and the one category each lives in. Configuration's
 * Import/Export (reload, import, export) goes to Maintenance › Backup; the
 * Settings tab's Reset UI, Settings Management and Danger Zone are Data.
 */
export const SECTION_TO_CATEGORY: Readonly<Record<string, string>> = {
  'config-import-export': 'maintenance/backup',
  'config-node-identity': 'identity',
  'config-device': 'device/device',
  'config-lora': 'lora',
  'config-position': 'device/position',
  'config-power': 'device/power',
  'config-display': 'device/display',
  'config-telemetry': 'modules/telemetry',
  'config-mqtt': 'modules/mqtt',
  'config-neighbor': 'modules/neighbor',
  'config-network': 'device/network',
  'config-extnotif': 'modules/extnotif',
  'config-storeforward': 'modules/storeforward',
  'config-rangetest': 'modules/rangetest',
  'config-cannedmsg': 'modules/cannedmsg',
  'config-audio': 'modules/audio',
  'config-remotehardware': 'modules/remotehardware',
  'config-detectionsensor': 'modules/detectionsensor',
  'config-paxcounter': 'modules/paxcounter',
  'config-statusmessage': 'modules/statusmessage',
  'config-trafficmanagement': 'modules/trafficmanagement',
  'config-meshbeacon': 'modules/meshbeacon',
  'config-tak': 'modules/tak',
  'config-serial': 'modules/serial',
  'config-ambientlighting': 'modules/ambientlighting',
  'config-security': 'security',
  'config-channels': 'channels',
  'config-backup': 'maintenance/backup',
  'config-firmware': 'maintenance/firmware',
  'config-danger': 'maintenance/danger',
  'settings-mqtt-bridge': 'mqtt-bridge',
  'settings-mqtt-native-send': 'mqtt-native-send',
  'settings-node-display': 'node-display',
  'settings-telemetry': 'telemetry',
  'settings-pki-dm': 'pki-dm',
  'settings-reliable-pki': 'reliable-pki',
  'settings-notifications': 'notifications',
  'settings-packet-monitor': 'packet-monitor',
  'settings-reset-ui': 'data',
  'settings-coverage-mqtt': 'coverage-recording',
  'settings-anon-mqtt-consent': 'anonymous-viewers',
  'settings-management': 'data',
  'settings-danger': 'data',
};

// The first definition of an id (Meshtastic's, where a MeshCore page shares it).
const BY_ID = new Map<string, CategoryDef>();
for (const c of CATEGORIES) if (!BY_ID.has(c.id)) BY_ID.set(c.id, c);

export function categoryById(id: string): CategoryDef | undefined {
  return BY_ID.get(id);
}

/**
 * Today's write gate for a category's controls on this device; without it the
 * viewer may only look. A group index (no category) follows the radio's.
 */
export function readOnlyFor(def: CategoryDef | undefined, hasPermission: GateCtx['hasPermission'], sourceId: string): boolean {
  // The viewer's own notification choices, open to every signed-in user.
  if (def?.id === 'notifications') return false;
  // Unblocking is a messages write on this source (today's route).
  if (def?.id === 'blocked') return !hasPermission('messages', 'write', { sourceId });
  // The bridge setup saves to the source row (MqttBridgeConfigurationView checks sources:write).
  if (def?.id === 'mqtt-bridge') return !hasPermission('sources', 'write');
  // Send over MQTT saves through its own route, which needs sources:write.
  if (def?.id === 'mqtt-native-send') return !hasPermission('sources', 'write');
  // A MeshCore remote target writes through today's remote admin routes.
  if (def?.remote === 'only' && def.sourceTypes.includes('meshcore')) return !hasPermission('remote_admin', 'write', { sourceId });
  // The serial console sends commands (MeshCoreLocalConsole's gate); a MeshCore page of today's Settings tab saves settings.
  if (def?.id === 'console' && def.sourceTypes.includes('meshcore')) return !hasPermission('configuration', 'write', { sourceId });
  // PKI DM decryption saves this source's configuration.
  const configuration = !def || def.scope === 'radio' || def.id === 'pki-dm';
  return !hasPermission(configuration ? 'configuration' : 'settings', 'write', { sourceId });
}

/** Categories this viewer may open on this device, in list order. */
export function visibleCategories(ctx: GateCtx): CategoryDef[] {
  return CATEGORIES.filter(
    (c) => (c.sourceTypes as string[]).includes(ctx.sourceType) && (ctx.remote ? !!c.remote : c.remote !== 'only') && (c.gate?.(ctx) ?? true),
  );
}

/**
 * What `/settings/<rest>` asks for: a category (its id may hold a slash, so
 * the longest match wins), a group's index, or nothing. `sub` is the rest of
 * the path, for a category's own deeper pages.
 */
export function resolveSettingsPath(rest: string): { categoryId?: string; group?: CategoryGroup; sub: string } {
  const parts = rest.split('/').filter(Boolean);
  if (parts.length >= 2 && BY_ID.has(`${parts[0]}/${parts[1]}`)) {
    return { categoryId: `${parts[0]}/${parts[1]}`, sub: parts.slice(2).join('/') };
  }
  // A group's index before a page of the same name (a MeshCore device's `maintenance` page reads it as its id).
  if (parts.length >= 1 && (GROUPS as readonly string[]).includes(parts[0])) {
    return { group: parts[0] as CategoryGroup, sub: parts.slice(1).join('/') };
  }
  if (parts.length >= 1 && BY_ID.has(parts[0])) return { categoryId: parts[0], sub: parts.slice(1).join('/') };
  return { sub: parts.join('/') };
}

/**
 * Every category with the words search should match it by (Task 5.4 lists
 * categories that are not mounted): today's section keywords, joined per category.
 */
export function categoryIndex(): Array<{ id: string; labelKey: string; keywords: string[] }> {
  const keyOnly = ((key: string) => key) as unknown as TFunction;
  const sections = [
    ...configurationNavItems(keyOnly, { showFirmware: true }),
    ...settingsNavItems(keyOnly, {
      mode: 'source',
      isAdmin: true,
      canWriteSettings: true,
      sourceType: 'mqtt_bridge',
      canReadSources: true,
      canReadConfiguration: true,
    }),
    // Reliable PKI and PKI DMs show on a radio only, so ask once more for a radio source.
    ...settingsNavItems(keyOnly, { mode: 'source', isAdmin: true, canWriteSettings: true, sourceType: 'meshtastic_tcp', canReadConfiguration: true }),
  ];
  const words = new Map<string, Set<string>>();
  for (const s of sections) {
    const id = SECTION_TO_CATEGORY[s.id];
    if (!id) continue;
    const set = words.get(id) ?? new Set<string>();
    for (const k of s.keywords ?? []) set.add(k);
    words.set(id, set);
  }
  return CATEGORIES.filter((c) => BY_ID.get(c.id) === c).map((c) => ({ id: c.id, labelKey: c.labelKey, keywords: [...(words.get(c.id) ?? [])] }));
}

/** Modules the firmware build or version leaves out, read as today's gates do (fail open on an unknown answer). */
export function moduleAvailable(id: string, supported: DeviceConfigState['supportedModules']): boolean {
  const name = id.replace(/^modules\//, '');
  if (!supported) return true;
  switch (name) {
    case 'statusmessage':
      return supported.statusmessage;
    case 'trafficmanagement':
      return supported.trafficManagement;
    case 'meshbeacon':
      return supported.meshBeacon;
    // Firmware before 2.8.0 (takConfig) shows TAK view only, as today, rather than folding it.
    case 'tak':
      return supported.tak !== false;
    case 'rangetest':
      return supported.rangetest !== false && supported.rangeTest !== false;
    case 'neighbor':
      return supported.neighborinfo !== false;
    default:
      return supported[name as keyof typeof supported] !== false;
  }
}

/** A module's On/Off at a glance, from its enable flag; null for a module without one. */
export function moduleOn(id: string, s: DeviceConfigState): boolean | null {
  switch (id.replace(/^modules\//, '')) {
    case 'ambientlighting': return s.ambientLedState;
    case 'audio': return s.audioCodec2Enabled;
    case 'cannedmsg': return s.cannedMsgEnabled;
    case 'detectionsensor': return s.detectionSensorEnabled;
    case 'extnotif': return s.extNotifEnabled;
    case 'meshbeacon': return s.meshBeaconListenEnabled || s.meshBeaconBroadcastEnabled;
    case 'mqtt': return s.mqttEnabled;
    case 'neighbor': return s.neighborInfoEnabled;
    case 'paxcounter': return s.paxcounterEnabled;
    case 'rangetest': return s.rangeTestEnabled;
    case 'remotehardware': return s.remoteHardwareEnabled;
    case 'serial': return s.serialEnabled;
    case 'statusmessage': return s.statusMessageNodeStatus.trim() !== '';
    case 'storeforward': return s.storeForwardEnabled;
    case 'telemetry':
      return s.deviceTelemetryEnabled || s.environmentMeasurementEnabled || s.airQualityEnabled || s.powerMeasurementEnabled || s.healthMeasurementEnabled;
    default: return null; // TAK and Traffic Management have no enable flag.
  }
}
