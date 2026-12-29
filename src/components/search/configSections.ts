/**
 * The catalogue of configurable sections MeshMonitor ships (#5182).
 *
 * Every settings-ish tab already rendered a `SectionNav` from an inline array
 * of `{ id, label }`. Those arrays are lifted here so there is ONE list per
 * surface, used by three consumers at once:
 *
 *   1. the tab itself, which still renders its `SectionNav` from it;
 *   2. the in-page filter inside that nav;
 *   3. the cross-page configuration palette, which has to know about sections
 *      on tabs that are not currently mounted.
 *
 * (3) is the reason this cannot be derived from the DOM: searching for "MQTT"
 * from the Nodes tab has to find the Configuration tab's MQTT panel, and that
 * panel does not exist until you navigate there.
 *
 * `keywords` exist for the gap between what a section is called and what a user
 * types. The in-page filter also matches a section's rendered text, so a
 * keyword is only needed for a word that does NOT appear on screen — "GPS" for
 * Position, "radio" for LoRa, "email" for Apprise. The palette has no rendered
 * text to fall back on, so it leans on them harder.
 */
import type { TFunction } from 'i18next';
import type { NavItem } from '../SectionNav';
import { isCoverageMqttSourceType } from '../../utils/coverage';
import { DEVICE_CONFIGURATION_NAV_ENTRY, GLOBAL_SETTINGS_NAV_ENTRY, SOURCE_SETTINGS_NAV_ENTRY } from '../nav/sourceNavEntries';
import { isMqttConsentFilterSourceType } from '../../utils/mqttConsentFilter';
import { isMeshCoreMqttFedSourceType } from '../../utils/meshcoreSourceTypes.js';

/**
 * i18next's `t`, exactly as the tabs already hold it.
 *
 * Aliased rather than narrowed to `(key, default) => string`: TFunction is a
 * heavily overloaded type and a narrower structural alias is not assignable
 * from it, so every caller would need a cast. Tests stub it the way
 * TracerouteParticipationPicker's already do — `as unknown as Translate`.
 */
export type Translate = TFunction;

/**
 * Settings sections that belong to the standalone global settings page.
 *
 * Moved here from SettingsTab so the palette can reason about which surface a
 * section lives on without importing that 3,000-line component.
 */
export const GLOBAL_SETTINGS_SECTIONS = new Set([
  'settings-language', 'settings-units',
  // Sorting preferences (#5368) — `preferredSortField`/`preferredSortDirection`/
  // `preferredDashboardSortOption` are plain global settings keys with no
  // per-source scoping (no sourceId column backs any of them), so the section
  // belongs here, not in SOURCE_SETTINGS_SECTIONS. It was misfiled into the
  // per-source set during the Settings split (#5182), which made it
  // unreachable from the Global Settings page even though its backing
  // props/context were already wired up there.
  'settings-sorting',
  'settings-appearance', 'settings-link-previews',
  'settings-privacy', 'settings-public-instance', 'settings-meshcore-messaging', 'settings-map',
  'settings-security',
  // Default Meshtastic source (#5245): one install-wide choice.
  'settings-default-source',
  'settings-remote-admin',
  'settings-apprise-server', 'settings-elevation',
  // MQTT root directory refresh (#6337): one global outbound service, like elevation.
  'settings-mqtt-root-directory',
  // Ducting overlay (#5734): one global outbound service, like elevation.
  'settings-ducting',
  // ADS-B flight matching (#5374): one global outbound service, like elevation.
  'settings-adsb',
  // MeshWars forwarder: one global outbound service, like ADS-B.
  'settings-meshwars',
  'settings-atak-cot',
  // Virtual Node message replay (#6160): one global, opt-in switch for the
  // install, like the CoT feed above.
  'settings-virtual-node-replay',
  'settings-backup',
  'settings-channel-database',
  'settings-scripts',
  'settings-maintenance', 'settings-analytics',
  // Position estimation is a single global, cross-source batch job (issue
  // #3271) — it belongs in global Settings, not the per-source Automation tab.
  'settings-position-estimation',
  // Mesh Issues Analysis is a single global, cross-source batch job (#4964)
  // — same reasoning as position estimation above.
  'settings-mesh-issues',
  // Auto-Enrichment runs one cross-source scheduler for the install (#5287).
  'settings-auto-enrichment',
  // Coverage Report retention is a single global setting (#5277 P1 WP2) —
  // same reasoning as position estimation/mesh issues above.
  'settings-coverage',
  // Message Translation settings (backend provider and defaults)
  'settings-translation',
  // Reticulum destination retention (#5683 follow-up): one cap for every
  // Reticulum source, so it left the per-source Settings page.
  'settings-reticulum',
  // Solar Monitoring (#6258 D5, #6523): openMeteoSolarService reads bare
  // getSetting and covers every source's nodes, so it is one per install.
  'settings-solar',
  // AI channel summaries (#6566): one AI endpoint for the install.
  'settings-ai-summary',
  // Restart / shutdown (#6258 D6): acts on the whole process, admin-only.
  'settings-system',
]);

/** Settings sections that belong to a source's own Settings tab. */
export const SOURCE_SETTINGS_SECTIONS = new Set([
  // MQTT bridge setup (#5683 follow-up): MeshMonitor's own connection and
  // filter settings for the bridge, saved to the source row. It used to be a
  // page of its own under a satellite "Configuration" entry, though nothing
  // on it is sent to a device.
  'settings-mqtt-bridge',
  'settings-node-display', 'settings-telemetry',
  // PKI DM decryption (#5683 follow-up): a MeshMonitor-side switch, moved
  // here from Device Configuration.
  'settings-pki-dm',
  // Reliable PKI per-source override (#5691): MeshMonitor behaviour for this
  // source's sends. The install-wide default lives in Global → Security.
  'settings-reliable-pki',
  'settings-notifications', 'settings-packet-monitor',
  'settings-reset-ui',
  // Coverage Report reception recording (#5277 P2 WP3 MQTT gateways, P3 WP4
  // MeshCore observers) — shown only on MQTT-shaped sources (see the
  // isCoverageMqttSourceType filter below), so it lives in the source, not
  // global, section set.
  'settings-coverage-mqtt',
  // Anonymous-viewer MQTT-consent filter (#5156): per-source, Meshtastic only.
  'settings-anon-mqtt-consent',
  // MQTT-native send (#4305): per-source, mqtt_broker/mqtt_bridge only.
  'settings-mqtt-native-send',
  'settings-management', 'settings-danger',
]);

export interface SettingsNavOptions {
  /**
   * `'global'` and `'source'` each render a subset; `undefined` is the legacy
   * "render everything" mode SettingsTab still supports.
   */
  mode?: 'global' | 'source';
  isAdmin: boolean;
  canWriteSettings: boolean;
  /** Unused since #5870: Database Maintenance runs on every backend. */
  databaseType?: 'sqlite' | 'postgres' | 'mysql' | null;
  firmwareOtaEnabled?: boolean;
  /**
   * The active source's `type` (e.g. `mqtt_broker`, `mqtt_bridge`,
   * `meshcore_mqtt`, `meshtastic_tcp`). Gates `settings-coverage-mqtt` to
   * MQTT-shaped sources (#5277 P2 WP3, widened P3 WP4) via
   * `isCoverageMqttSourceType`. `undefined`/`null` hides it, matching the
   * global-settings surface where no single source applies.
   */
  sourceType?: string | null;
  /**
   * The viewer may read the source list (`sources:read`). With an
   * `mqtt_bridge` source it shows the bridge setup section, whose
   * `GET /api/sources/:id` needs that grant.
   */
  canReadSources?: boolean;
  /**
   * The viewer may read this source's device configuration
   * (`configuration:read`): the grant `GET /api/sources/:id/pki-dm/status`
   * checks. Shows the PKI DM decryption section on a Meshtastic radio source.
   */
  canReadConfiguration?: boolean;
}

/**
 * True for a source whose App-rendered pages include Device Configuration: a
 * Meshtastic radio. MQTT brokers and bridges have no device (#5367), and
 * MeshCore and Reticulum sources render their own pages. Mirrors App's
 * `configuration` tab gate; `null` (no source in view) is false.
 */
export function hasDeviceConfigurationPage(sourceType: string | null | undefined): boolean {
  if (!sourceType) return false;
  return !['mqtt_bridge', 'mqtt_broker', 'meshcore', 'reticulum'].includes(sourceType) && !isMeshCoreMqttFedSourceType(sourceType);
}

/**
 * Sections of the Settings tab.
 *
 * The visibility conditions mirror the tab's own — an entry the tab will not
 * render must not appear in either the nav or the palette, or the palette hands
 * out deep links that land on nothing.
 */
/**
 * Puts each item under its group's heading and sorts the list into group order
 * (the order of `groups`). The sort is stable, so items keep page order within
 * a group. An id missing from `groups` stays ungrouped and sorts first.
 */
function assignGroups(items: NavItem[], groups: Array<[string, string[]]>): NavItem[] {
  const groupOf = new Map<string, number>();
  groups.forEach(([, ids], index) => ids.forEach((id) => groupOf.set(id, index)));
  const rank = (item: NavItem) => groupOf.get(item.id) ?? -1;
  return items
    .map((item) => {
      const index = groupOf.get(item.id);
      return index === undefined ? item : { ...item, group: groups[index][0] };
    })
    .sort((a, b) => rank(a) - rank(b));
}

export function settingsNavItems(t: Translate, options: SettingsNavOptions): NavItem[] {
  const { mode, isAdmin, canWriteSettings, sourceType, canReadSources = false, canReadConfiguration = false } = options;
  const inMode = (id: string) =>
    !mode || (mode === 'global' ? GLOBAL_SETTINGS_SECTIONS.has(id) : SOURCE_SETTINGS_SECTIONS.has(id));

  const items: NavItem[] = [
    { id: 'settings-language', label: t('settings.language'), keywords: ['locale', 'translation'] },
    { id: 'settings-units', label: t('settings.units_and_formats'), keywords: ['metric', 'imperial', 'celsius', 'fahrenheit', 'kilometers', 'miles', 'date', 'time', 'clock'] },
    { id: 'settings-sorting', label: t('settings.sorting'), keywords: ['order', 'sort'] },
    { id: 'settings-appearance', label: t('settings.appearance'), keywords: ['theme', 'dark', 'light', 'colors', 'icons', 'font'] },
    { id: 'settings-link-previews', label: t('settings.link_previews', 'Link Previews'), keywords: ['url', 'unfurl'] },
    { id: 'settings-privacy', label: t('settings.privacy', 'Privacy'), keywords: ['terms', 'policy', 'gdpr', 'contact'] },
    { id: 'settings-public-instance', label: t('settings.public_instance_enabled', 'Public-instance mode'), keywords: ['public', 'anonymous', 'redact', 'privacy', 'embed'] },
    { id: 'settings-meshcore-messaging', label: t('settings.meshcore_messaging', 'MeshCore Messaging'), keywords: ['meshcore', 'chat'] },
    { id: 'settings-map', label: t('settings.map'), keywords: ['tiles', 'tileset', 'basemap', 'markers', 'pins', 'zoom'] },
    { id: 'settings-mqtt-bridge', label: t('mqtt_bridge_config.title', 'MQTT Bridge Configuration'), keywords: ['bridge', 'broker', 'upstream', 'url', 'username', 'password', 'forwarding', 'subscribe', 'publish', 'topics', 'geo', 'filter', 'rewrite', 'uplink', 'downlink'] },
    { id: 'settings-node-display', label: t('settings.node_display'), keywords: ['nodes', 'list', 'columns', 'age', 'inactive', 'aircraft', 'plane', 'altitude', 'AGL', 'balloon', 'drone'] },
    { id: 'settings-telemetry', label: t('settings.telemetry'), keywords: ['battery', 'voltage', 'charts', 'graphs', 'sensors'] },
    { id: 'settings-notifications', label: t('settings.notifications_and_security'), keywords: ['alerts', 'sounds', 'audio', 'desktop'] },
    { id: 'settings-security', label: t('settings.security', 'Security'), keywords: ['pki', 'keys', 'encryption', 'reliable pki', 'nodeinfo'] },
    { id: 'settings-pki-dm', label: t('config.pki_dm.title', 'PKI Direct Message Decryption'), keywords: ['pki', 'dm', 'direct message', 'decrypt', 'private key', 'encryption'] },
    { id: 'settings-reliable-pki', label: t('settings.reliable_pki.title', 'Reliable PKI'), keywords: ['pki', 'nodeinfo', 'node info', 'encryption', 'keys', 'prime', 'telemetry', 'dm'] },
    { id: 'settings-packet-monitor', label: t('settings.packet_monitor'), keywords: ['packets', 'logging', 'capture'] },
    { id: 'settings-solar', label: t('settings.solar_monitoring'), keywords: ['sun', 'sunlight', 'panel', 'power', 'battery', 'weather', 'cloud', 'open-meteo'] },
    { id: 'settings-default-source', label: t('settings.default_source.title', 'Default Meshtastic source'), keywords: ['default', 'primary', 'source', 'radio', 'gateway', 'outbound', 'send', 'api'] },
    { id: 'settings-remote-admin', label: t('settings.remote_admin_section', 'Remote Administration'), keywords: ['admin', 'password', 'credentials'] },
    { id: 'settings-apprise-server', label: t('settings.apprise_server_section', 'Apprise API Server'), keywords: ['notifications', 'email', 'push', 'webhook'] },
    { id: 'settings-elevation', label: t('settings.elevation_section', 'Elevation / Terrain'), keywords: ['dem', 'terrain', 'altitude', 'height'] },
    { id: 'settings-mqtt-root-directory', label: t('settings.mqtt_root_directory_section', 'MQTT root directory refresh'), keywords: ['mqtt', 'root', 'topic', 'directory', 'community', 'meshtastic', 'finder'] },
    { id: 'settings-ducting', label: t('settings.ducting_section', 'Tropospheric ducting overlay'), keywords: ['ducting', 'tropo', 'tropospheric', 'refraction', 'gfs', 'noaa', 'propagation', 'weather'] },
    { id: 'settings-adsb', label: t('settings.adsb_section', 'Flight matching (ADS-B)'), keywords: ['adsb', 'ads-b', 'aircraft', 'flight', 'plane', 'callsign', 'adsb.lol', 'adsb.fi'] },
    { id: 'settings-virtual-node-replay', label: t('settings.vn_replay_section', 'Virtual Node message replay'), keywords: ['virtual node', 'vn', 'replay', 'reconnect', 'missed', 'messages', 'android', 'app', 'backlog'] },
    { id: 'settings-meshwars', label: t('settings.meshwars.title', 'MeshWars'), keywords: ['meshwars', 'game', 'territory', 'wardriving', 'meshmapper', 'meshcore'] },
    { id: 'settings-ai-summary', label: t('settings.ai_summary.title', 'AI channel summaries'), keywords: ['ai', 'llm', 'openai', 'ollama', 'summary', 'summarize', 'digest', 'gpt', 'model'] },
    { id: 'settings-translation', label: t('settings.translation_section', 'Message Translation'), keywords: ['translate', 'translation', 'language', 'libretranslate', 'openai', 'deepl', 'ollama'] },
    { id: 'settings-backup', label: t('settings.system_backup', 'System Backup'), keywords: ['restore', 'export', 'import', 'archive'] },
    { id: 'settings-channel-database', label: t('channel_database.title', 'Channel Database'), keywords: ['psk', 'decrypt', 'channels', 'keys'] },
    { id: 'settings-scripts', label: t('settings.scripts_section', 'Scripts'), keywords: ['javascript', 'automation', 'code'] },
    { id: 'settings-maintenance', label: t('maintenance.title', 'Database Maintenance'), keywords: ['vacuum', 'sqlite', 'purge', 'cleanup'] },
    { id: 'settings-reticulum', label: t('reticulum.settings.title', 'Reticulum Settings'), keywords: ['reticulum', 'destinations', 'retention', 'cap', 'prune', 'rnode'] },
    { id: 'settings-reset-ui', label: t('settings.reset_ui_positions'), keywords: ['layout', 'widgets', 'reset'] },
    { id: 'settings-analytics', label: t('settings.analytics'), keywords: ['telemetry', 'usage', 'stats'] },
    { id: 'settings-position-estimation', label: t('automation.position_estimation.title', 'Position Estimation'), keywords: ['gps', 'location', 'estimate', 'triangulation'] },
    { id: 'settings-mesh-issues', label: t('automation.mesh_issues.title', 'Mesh Issues Analysis'), keywords: ['diagnostics', 'health', 'problems'] },
    { id: 'settings-auto-enrichment', label: t('automation.auto_enrichment.title', 'Auto-Enrichment'), keywords: ['nodeinfo', 'enrichment', 'fix all', 'schedule', 'cron'] },
    { id: 'settings-coverage', label: t('settings.coverage_section', 'Coverage Report'), keywords: ['coverage', 'range test', 'retention', 'survey', 'direct rf', 'zero hop'] },
    { id: 'settings-coverage-mqtt', label: t('settings.coverage_mqtt_section', 'Coverage recording'), keywords: ['coverage', 'gateway', 'mqtt', 'survey', 'range test', 'observer', 'meshcore'] },
    { id: 'settings-anon-mqtt-consent', label: t('settings.anon_mqtt_consent.title', 'Anonymous viewers'), keywords: ['anonymous', 'privacy', 'mqtt', 'ok to mqtt', 'consent', 'public', 'gdpr', 'hide'] },
    { id: 'settings-mqtt-native-send', label: t('settings.mqtt_native.title', 'Send over MQTT (no radio)'), keywords: ['mqtt', 'send', 'nodeless', 'transmit', 'downlink', 'node id', 'native'] },
    { id: 'settings-management', label: t('settings.settings_management'), keywords: ['export', 'import', 'reset'] },
    { id: 'settings-danger', label: t('settings.danger_zone'), keywords: ['delete', 'purge', 'wipe', 'reset'] },
    { id: 'settings-system', label: t('settings.system_section', 'Restart / Shutdown'), keywords: ['restart', 'shutdown', 'reboot', 'container', 'docker', 'power'] },
  ];

  const adminOnly = new Set([
    'settings-default-source',
    'settings-remote-admin', 'settings-apprise-server', 'settings-elevation', 'settings-mqtt-root-directory', 'settings-ducting', 'settings-adsb', 'settings-solar', 'settings-meshwars',
    'settings-translation', 'settings-ai-summary', 'settings-channel-database', 'settings-scripts', 'settings-analytics', 'settings-system',
    // #6647: the server routes behind these two are admin-only.
    'settings-backup', 'settings-maintenance',
  ]);
  const settingsWriteOnly = new Set(['settings-position-estimation', 'settings-mesh-issues', 'settings-auto-enrichment', 'settings-coverage', 'settings-coverage-mqtt', 'settings-anon-mqtt-consent']);

  const grouped = assignGroups(items, [
    [t('nav_group.display', 'Display'), ['settings-language', 'settings-units', 'settings-sorting', 'settings-appearance', 'settings-link-previews', 'settings-meshcore-messaging', 'settings-map', 'settings-node-display', 'settings-telemetry', 'settings-reset-ui']],
    [t('nav_group.sources', 'Sources & radio'), ['settings-mqtt-native-send', 'settings-default-source', 'settings-remote-admin', 'settings-mqtt-root-directory', 'settings-virtual-node-replay', 'settings-channel-database', 'settings-packet-monitor', 'settings-reticulum']],
    [t('nav_group.privacy', 'Privacy & security'), ['settings-privacy', 'settings-public-instance', 'settings-anon-mqtt-consent', 'settings-security', 'settings-pki-dm', 'settings-reliable-pki']],
    [t('nav_group.integrations', 'Notifications & integrations'), ['settings-notifications', 'settings-apprise-server', 'settings-ai-summary', 'settings-translation', 'settings-scripts']],
    [t('nav_group.analysis', 'Maps & analysis'), ['settings-solar', 'settings-elevation', 'settings-ducting', 'settings-adsb', 'settings-meshwars', 'settings-position-estimation', 'settings-mesh-issues', 'settings-auto-enrichment', 'settings-coverage', 'settings-coverage-mqtt']],
    [t('nav_group.system', 'System'), ['settings-backup', 'settings-maintenance', 'settings-analytics', 'settings-management', 'settings-system', 'settings-danger']],
  ]);

  return grouped.filter((item) => {
    if (!inMode(item.id)) return false;
    if (adminOnly.has(item.id) && !isAdmin) return false;
    if (settingsWriteOnly.has(item.id) && !canWriteSettings) return false;
    if (item.id === 'settings-mqtt-bridge' && !(sourceType === 'mqtt_bridge' && canReadSources)) return false;
    if (item.id === 'settings-pki-dm' && !(hasDeviceConfigurationPage(sourceType) && canReadConfiguration)) return false;
    // Reliable PKI only acts on a Meshtastic radio source's own sends.
    if (item.id === 'settings-reliable-pki' && !hasDeviceConfigurationPage(sourceType)) return false;
    // Coverage recording only means anything on an MQTT-shaped source
    // (mqtt_broker/mqtt_bridge/meshcore_mqtt) — see isCoverageMqttSourceType
    // (#5277 P2 WP3, widened P3 WP4).
    if (item.id === 'settings-coverage-mqtt' && !isCoverageMqttSourceType(sourceType)) return false;
    // The MQTT-consent filter needs an ok_to_mqtt bit: Meshtastic sources only (#5156).
    if (item.id === 'settings-anon-mqtt-consent' && !isMqttConsentFilterSourceType(sourceType)) return false;
    // MQTT-native send (#4305): MQTT broker/bridge sources, for viewers who
    // can read the source setup (the section saves with sources:write).
    if (item.id === 'settings-mqtt-native-send' && !((sourceType === 'mqtt_bridge' || sourceType === 'mqtt_broker') && canReadSources)) return false;
    return true;
  });
}

export interface ConfigurationNavOptions {
  /**
   * Firmware Updates is offered to an admin on an install with OTA enabled:
   * the same gate the section renders behind. It acts on the device, so it
   * lives here and not under Settings (#5683 follow-up).
   */
  showFirmware?: boolean;
}

/** Sections of the per-source Configuration (device radio config) tab. */
export function configurationNavItems(t: Translate, options: ConfigurationNavOptions = {}): NavItem[] {
  const items: NavItem[] = [
    { id: 'config-import-export', label: t('config.import_export_title', 'Import/Export'), keywords: ['backup', 'restore', 'yaml', 'reload', 'refresh'] },
    { id: 'config-node-identity', label: t('config.node_identity', 'Node Identity'), keywords: ['name', 'shortname', 'longname', 'role'] },
    { id: 'config-device', label: t('config.device_config', 'Device'), keywords: ['role', 'rebroadcast', 'button', 'buzzer'] },
    { id: 'config-lora', label: t('config.lora_config', 'LoRa'), keywords: ['radio', 'region', 'preset', 'frequency', 'hops', 'bandwidth', 'spreading', 'tx', 'power'] },
    { id: 'config-position', label: t('config.position_config', 'Position'), keywords: ['gps', 'gnss', 'location', 'fixed', 'broadcast', 'smart'] },
    { id: 'config-power', label: t('config.power_config', 'Power'), keywords: ['battery', 'sleep', 'shutdown', 'charge'] },
    { id: 'config-display', label: t('config.display_config', 'Display'), keywords: ['screen', 'oled', 'brightness', 'timeout'] },
    { id: 'config-telemetry', label: t('config.telemetry_config', 'Telemetry'), keywords: ['sensors', 'battery', 'environment', 'interval'] },
    { id: 'config-mqtt', label: t('config.mqtt_config', 'MQTT'), keywords: ['broker', 'uplink', 'downlink', 'json'] },
    { id: 'config-neighbor', label: t('config.neighbor_info', 'Neighbor Info'), keywords: ['neighbours', 'neighbors'] },
    { id: 'config-network', label: t('config.network_config', 'Network'), keywords: ['wifi', 'ethernet', 'ip', 'ntp', 'dns'] },
    { id: 'config-extnotif', label: t('extnotif_config.title', 'External Notification'), keywords: ['buzzer', 'led', 'alert', 'ringtone'] },
    { id: 'config-storeforward', label: t('storeforward_config.title', 'Store & Forward'), keywords: ['history', 'router'] },
    { id: 'config-rangetest', label: t('rangetest_config.title', 'Range Test'), keywords: ['distance', 'test'] },
    { id: 'config-cannedmsg', label: t('cannedmsg_config.title', 'Canned Messages'), keywords: ['quick', 'preset', 'replies'] },
    { id: 'config-audio', label: t('audio_config.title', 'Audio'), keywords: ['codec2', 'voice', 'ptt'] },
    { id: 'config-remotehardware', label: t('remotehardware_config.title', 'Remote Hardware'), keywords: ['gpio', 'pins'] },
    { id: 'config-detectionsensor', label: t('detectionsensor_config.title', 'Detection Sensor'), keywords: ['gpio', 'trigger', 'motion'] },
    { id: 'config-paxcounter', label: t('paxcounter_config.title', 'Paxcounter'), keywords: ['wifi', 'bluetooth', 'count'] },
    { id: 'config-statusmessage', label: t('statusmessage_config.title', 'Status Message') },
    { id: 'config-trafficmanagement', label: t('trafficmanagement_config.title', 'Traffic Management'), keywords: ['airtime', 'duty', 'rate'] },
    { id: 'config-meshbeacon', label: t('meshbeacon_config.title', 'MeshBeacon'), keywords: ['beacon', 'onboarding'] },
    { id: 'config-tak', label: t('tak_config.title', 'TAK'), keywords: ['atak', 'team', 'role', 'tracker', 'cot'] },
    { id: 'config-serial', label: t('serial_config.title', 'Serial'), keywords: ['uart', 'baud', 'gpio'] },
    { id: 'config-ambientlighting', label: t('ambientlighting_config.title', 'Ambient Lighting'), keywords: ['led', 'rgb', 'color'] },
    { id: 'config-security', label: t('security_config.title', 'Security'), keywords: ['pki', 'keys', 'admin', 'serial'] },
    { id: 'config-channels', label: t('config.channels', 'Channels'), keywords: ['psk', 'primary', 'slots'] },
    { id: 'config-backup', label: t('config.backup_management', 'Backup'), keywords: ['restore', 'snapshot'] },
    { id: 'config-firmware', label: t('firmware.title', 'Firmware Updates'), keywords: ['ota', 'update', 'flash', 'firmware'] },
    // Last on the page, as on MeshCore (#5830).
    { id: 'config-danger', label: t('config.danger_zone', 'Danger zone'), keywords: ['reboot', 'restart', 'purge', 'shutdown', 'factory reset'] },
  ];
  return assignGroups(
    items.filter((item) => item.id !== 'config-firmware' || options.showFirmware === true),
    [
      [t('nav_group.radio', 'Radio'), ['config-node-identity', 'config-device', 'config-lora', 'config-position', 'config-power', 'config-display', 'config-network', 'config-security', 'config-channels']],
      [t('nav_group.modules', 'Modules'), ['config-telemetry', 'config-mqtt', 'config-neighbor', 'config-extnotif', 'config-storeforward', 'config-rangetest', 'config-cannedmsg', 'config-audio', 'config-remotehardware', 'config-detectionsensor', 'config-paxcounter', 'config-statusmessage', 'config-trafficmanagement', 'config-meshbeacon', 'config-tak', 'config-serial', 'config-ambientlighting']],
      [t('nav_group.maintenance', 'Maintenance'), ['config-backup', 'config-firmware', 'config-danger']],
    ],
  );
}

/** Sections of the per-source Automation tab. */
export function automationNavItems(t: Translate): NavItem[] {
  return assignGroups([
    { id: 'airtime-cutoff', label: t('automation.airtime_cutoff.title', 'Cutoff Airtime Utilization Threshold'), keywords: ['duty cycle', 'channel', 'utilization'] },
    { id: 'auto-welcome', label: t('automation.welcome.title', 'Auto Welcome'), keywords: ['greeting', 'new node'] },
    { id: 'auto-favorite', label: t('automation.auto_favorite.title', 'Auto Favorite'), keywords: ['star', 'favourite'] },
    { id: 'auto-traceroute', label: t('automation.traceroute.title', 'Auto Traceroute'), keywords: ['route', 'path', 'hops'] },
    { id: 'auto-localstats', label: t('automation.auto_localstats.title', 'Auto Remote LocalStats'), keywords: ['telemetry', 'stats'] },
    { id: 'auto-ping', label: t('automation.auto_ping.title', 'Auto Ping'), keywords: ['keepalive', 'reachability'] },
    { id: 'auto-heap-management', label: t('automation.auto_heap.title', 'Auto Heap Management'), keywords: ['memory', 'reboot'] },
    { id: 'remote-admin-scanner', label: t('automation.remote_admin_scanner.title', 'Remote Admin Scanner'), keywords: ['admin', 'discover'] },
    { id: 'auto-time-sync', label: t('automation.time_sync.title', 'Auto Time Sync'), keywords: ['clock', 'ntp', 'rtc'] },
    { id: 'auto-acknowledge', label: t('automation.acknowledge.title', 'Auto Acknowledge'), keywords: ['ack', 'reply'] },
    { id: 'auto-announce', label: t('automation.announce.title', 'Auto Announce'), keywords: ['broadcast', 'scheduled', 'message'] },
    { id: 'auto-responder', label: t('automation.auto_responder.title', 'Auto Responder'), keywords: ['reply', 'bot', 'keyword'] },
    { id: 'forwarding', label: t('forwarding.title', 'Forwarding'), keywords: ['forward', 'relay', 'bridge', 'copy', 'phone'] },
    { id: 'auto-key-management', label: t('automation.auto_key_management.title', 'Auto Key Management'), keywords: ['pki', 'key mismatch', 'nodeinfo'] },
    { id: 'timer-triggers', label: t('automation.timer_triggers.title', 'Timer Triggers'), keywords: ['schedule', 'cron', 'timed events'] },
    { id: 'geofence-triggers', label: t('automation.geofence_triggers.title', 'Geofence Triggers'), keywords: ['location', 'area', 'boundary'] },
    { id: 'auto-delete-by-distance', label: t('automation.distance_delete.title', 'Auto Delete by Distance'), keywords: ['purge', 'range', 'cleanup'] },
    { id: 'ignored-nodes', label: t('automation.ignored_nodes.title', 'Ignored Nodes'), keywords: ['block', 'mute', 'blacklist'] },
  ], [
    [t('nav_group.messaging', 'Messaging'), ['auto-welcome', 'auto-acknowledge', 'auto-announce', 'auto-responder', 'forwarding']],
    [t('nav_group.network', 'Network'), ['airtime-cutoff', 'auto-traceroute', 'auto-localstats', 'auto-ping', 'auto-time-sync', 'auto-heap-management', 'remote-admin-scanner']],
    [t('nav_group.nodes', 'Nodes'), ['auto-favorite', 'auto-key-management', 'auto-delete-by-distance', 'ignored-nodes']],
    [t('nav_group.triggers', 'Triggers'), ['timer-triggers', 'geofence-triggers']],
  ]);
}

/**
 * Which optional sections the MeshCore Device Configuration page renders.
 * Each flag is the exact mount condition the view uses, so a chip never
 * points at a section that is not on the page.
 */
export interface MeshCoreConfigurationNavOptions {
  /** Path hash size and default scope: companion firmware only. */
  isCompanion?: boolean;
  showChannels?: boolean;
  showContactSync?: boolean;
  showConsole?: boolean;
  showObserver?: boolean;
  showDangerZone?: boolean;
  /** Device backups (#6285): a Companion source the viewer may read configuration on. */
  showBackups?: boolean;
  /** Repeater settings form (#6255): a connected Repeater whose settings were read. */
  showRepeaterSettings?: boolean;
  /** Device keys (#6964): connected, or the public key is known. */
  showSecurity?: boolean;
  /** Repeater clock row (#6255): a connected Repeater. */
  showRepeaterClock?: boolean;
}

/**
 * Sections of a MeshCore source's Device Configuration page.
 *
 * The id sits on a wrapper around the WHOLE section (header and body), not on
 * the ConfigSection header, so the in-page filter hides a section entirely
 * instead of leaving its body behind.
 *
 * Not in the cross-page palette: MeshCore sources render their own page
 * (MeshCoreSourcePage), which does not mount the palette, and its views are
 * picked from in-page state rather than a route a deep link could reach.
 */
export function meshcoreConfigurationNavItems(t: Translate, options: MeshCoreConfigurationNavOptions = {}): NavItem[] {
  // `show` absent means the section is always on the page.
  const items: Array<NavItem & { show?: boolean }> = [
    { id: 'meshcore-config-name', label: t('meshcore.config.device_name', 'Device name'), keywords: ['identity', 'rename', 'advert'] },
    { id: 'meshcore-config-location', label: t('meshcore.config.location', 'Location'), keywords: ['gps', 'position', 'coordinates', 'advert'] },
    { id: 'meshcore-config-repeater-adverts', label: t('meshcore.repeater.adverts_title', 'Adverts & forwarding'), keywords: ['advert', 'flood', 'repeat', 'airtime factor', 'delay', 'hops'], show: options.showRepeaterSettings === true },
    { id: 'meshcore-config-repeater-access', label: t('meshcore.repeater.access_title', 'Access'), keywords: ['password', 'guest', 'admin', 'login', 'read only'], show: options.showRepeaterSettings === true },
    { id: 'meshcore-config-repeater-clock', label: t('meshcore.repeater.clock_title', 'Clock'), keywords: ['time', 'sync', 'rtc'], show: options.showRepeaterClock === true },
    { id: 'meshcore-config-radio', label: t('meshcore.config.radio_params', 'Radio parameters'), keywords: ['lora', 'preset', 'frequency', 'bandwidth', 'spreading factor', 'coding rate', 'region'] },
    { id: 'meshcore-config-tx-power', label: t('meshcore.config.tx_power', 'TX Power'), keywords: ['transmit', 'dbm', 'output'] },
    { id: 'meshcore-config-telemetry', label: t('meshcore.config.telemetry', 'Telemetry'), keywords: ['battery', 'sensors', 'environment'] },
    { id: 'meshcore-path-hash', label: t('meshcore.path_hash.title', 'Default path hash size'), keywords: ['path', 'hash', 'routing', 'bytes'], show: options.isCompanion === true },
    { id: 'meshcore-default-scope', label: t('meshcore.scope.title', 'Default region / scope'), keywords: ['region', 'scope', 'flood'], show: options.isCompanion === true },
    { id: 'meshcore-sender-names', label: t('meshcore.sender_names.title', 'Sender names'), keywords: ['sender', 'name', 'api', 'impersonate', 'bot'], show: options.isCompanion === true },
    { id: 'meshcore-channels', label: t('meshcore.channels.title', 'Channels'), keywords: ['psk', 'secret', 'hashtag', 'slots'], show: options.showChannels === true },
    { id: 'meshcore-contact-sync', label: t('meshcore.contact_sync.title', 'Radio contact list'), keywords: ['contacts', 'sync', 'auto add', 'favorites'], show: options.showContactSync === true },
    { id: 'meshcore-device-actions', label: t('meshcore.settings.actions', 'Device actions'), keywords: ['advert', 'flood', 'zero hop', 'discover', 'clock', 'time'] },
    { id: 'meshcore-local-console', label: t('meshcore.localConsole.title', 'Device console'), keywords: ['cli', 'terminal', 'commands', 'serial'], show: options.showConsole === true },
    { id: 'meshcore-observer', label: t('meshcore.observer.title', 'Analyzer Observer'), keywords: ['mqtt', 'analyzer', 'broker', 'upload', 'keys'], show: options.showObserver === true },
    { id: 'meshcore-config-security', label: t('security_config.title', 'Security'), keywords: ['public key', 'private key', 'identity', 'backup', 'restore'], show: options.showSecurity === true },
    { id: 'meshcore-config-backup', label: t('config.backup_management', 'Backup'), keywords: ['restore', 'snapshot', 'export', 'yaml'], show: options.showBackups === true },
    // Last on the page, as on Meshtastic.
    { id: 'meshcore-device-management', label: t('config.danger_zone', 'Danger zone'), keywords: ['reboot', 'restart', 'shut down', 'factory reset'], show: options.showDangerZone === true },
  ];
  return items
    .filter((item) => item.show !== false)
    .map(({ id, label, keywords }) => ({ id, label, keywords }));
}

/** Sections of a MeshCore source's Automations page. */
export function meshcoreAutomationNavItems(t: Translate, opts: { includeAutoPing?: boolean } = {}): NavItem[] {
  // Same order as the Meshtastic Automation tab (#6701); MeshCore-only
  // sections sit in the slot of their closest Meshtastic sibling.
  const items: NavItem[] = [
    { id: 'meshcore-automation-auto-welcome', label: t('meshcore.automation.auto_welcome.title', 'Auto Welcome'), keywords: ['welcome', 'greet', 'greeting', 'new node', 'hello', 'intro'] },
    { id: 'meshcore-automation-auto-favorite', label: t('meshcore.automation.auto_favorite.title', 'Auto Favorite'), keywords: ['favorite', 'favourite', 'star', 'pin', 'active', 'contact', 'sweep'] },
    { id: 'meshcore-automation-flood-budget', label: t('meshcore.automation.flood_budget.section_title', 'Automatic Flood Budget'), keywords: ['flood', 'budget', 'neighbors', 'neighbours', 'telemetry', 'airtime'] },
    { id: 'meshcore-automation-remote-telemetry', label: t('meshcore.automation.remote_telemetry.title', 'Remote Telemetry'), keywords: ['telemetry', 'poll', 'battery', 'sensor', 'metrics', 'schedule'] },
    // Auto Ping (#5953) is Companion-only; the view passes includeAutoPing.
    ...(opts.includeAutoPing
      ? [{ id: 'meshcore-automation-auto-ping', label: t('automation.auto_ping.title', 'Auto Ping'), keywords: ['ping', 'coverage', 'route', 'rtt', 'flood', 'direct'] }]
      : []),
    { id: 'meshcore-automation-time-sync', label: t('meshcore.automation.time_sync.title', 'Time Sync'), keywords: ['clock', 'time', 'rtc', 'repeater', 'schedule', 'sync'] },
    { id: 'meshcore-automation-auto-ack', label: t('meshcore.automation.autoack.title', 'Auto-Acknowledge'), keywords: ['ack', 'reply', 'ping', 'test'] },
    { id: 'meshcore-automation-auto-announce', label: t('meshcore.automation.announce.title', 'Auto-Announce'), keywords: ['broadcast', 'scheduled', 'advert', 'message'] },
    { id: 'meshcore-automation-auto-responder', label: t('meshcore.automation.responder.title', 'Auto-Responder'), keywords: ['reply', 'bot', 'keyword', 'trigger'] },
    { id: 'meshcore-automation-forwarding', label: t('forwarding.title', 'Forwarding'), keywords: ['forward', 'relay', 'bridge', 'copy'] },
    { id: 'meshcore-automation-timer-triggers', label: t('meshcore.automation.timers.title', 'Timer Triggers'), keywords: ['schedule', 'cron', 'timed events'] },
    { id: 'meshcore-automation-auto-delete-distance', label: t('meshcore.automation.delete_distance.title', 'Auto Delete by Distance'), keywords: ['purge', 'distance', 'prune', 'cleanup', 'remove', 'far'] },
  ];
  return items;
}

/** Sections of the per-source Notifications tab. */
export function notificationsNavItems(t: Translate): NavItem[] {
  return [
    { id: 'notif-services', label: t('notifications.services_title', 'Services'), keywords: ['filters', 'alerts', 'triggers'] },
    { id: 'notif-webpush', label: t('notifications.webpush_title', 'Web Push'), keywords: ['browser', 'desktop', 'subscribe'] },
    { id: 'notif-apprise', label: t('notifications.apprise_title', 'Apprise'), keywords: ['email', 'discord', 'telegram', 'webhook', 'slack'] },
  ];
}

/** Sections of the per-source Admin (remote administration) tab. */
export function adminCommandsNavItems(t: Translate): NavItem[] {
  return [
    { id: 'admin-target-node', label: t('admin_commands.target_node', 'Target Node'), keywords: ['remote', 'select'] },
    { id: 'radio-config', label: t('admin_commands.radio_configuration', 'Radio Configuration'), keywords: ['lora', 'region', 'preset'] },
    { id: 'device-config', label: t('admin_commands.device_configuration', 'Device Configuration'), keywords: ['role', 'position', 'power', 'display'] },
    { id: 'module-config', label: t('admin_commands.module_configuration', 'Module Configuration'), keywords: ['mqtt', 'telemetry', 'serial', 'modules'] },
    { id: 'admin-import-export', label: t('admin_commands.config_import_export', 'Import/Export'), keywords: ['backup', 'restore'] },
    { id: 'admin-node-management', label: t('admin_commands.node_favorites_ignored', 'Node Management'), keywords: ['favorites', 'ignored', 'reboot'] },
    { id: 'admin-auto-favorites', label: t('auto_favorite.nav', 'Automatic Favorites'), keywords: ['star', 'favourite'] },
    { id: 'admin-cli-console', label: t('admin_commands.cli_console.title', 'Remote CLI console'), keywords: ['cli', 'console', 'terminal', 'command'] },
  ];
}

/** One searchable page in the palette. */
export interface ConfigSurface {
  /** Stable, non-translated identity — used as a React key and in tests. */
  key: string;
  /** Translated page name, shown as the result group heading. */
  label: string;
  /** Router path to navigate to. The section id is appended as the hash. */
  path: string;
  items: NavItem[];
}

export interface ConfigSurfaceContext extends SettingsNavOptions {
  /**
   * The source whose tabs should be offered, or `null` when the palette is open
   * outside a source (the standalone global settings page).
   *
   * Per-source surfaces are omitted rather than guessed at: with several
   * sources configured, silently picking one and navigating there is worse than
   * not offering the result.
   */
  sourceId: string | null;
  /** Whether the current user may see the per-source Admin tab at all. */
  canUseAdmin?: boolean;
}

/**
 * Every surface the palette should search, in the order results are grouped.
 */
export function buildConfigSurfaces(t: Translate, context: ConfigSurfaceContext): ConfigSurface[] {
  const { sourceId, canUseAdmin = false, ...settingsOptions } = context;
  const surfaces: ConfigSurface[] = [];

  if (sourceId) {
    const base = `/source/${encodeURIComponent(sourceId)}`;
    surfaces.push({
      key: 'source-settings',
      label: t(SOURCE_SETTINGS_NAV_ENTRY.labelKey, SOURCE_SETTINGS_NAV_ENTRY.fallback),
      path: `${base}/settings`,
      items: settingsNavItems(t, { ...settingsOptions, mode: 'source' }),
    });
    // An MQTT broker or bridge has no Device Configuration page (#5367), so
    // the palette must not hand out links to one: a search for "firmware"
    // there would land on nothing. An unknown type keeps the surface, as before.
    const sourceType = settingsOptions.sourceType;
    if (sourceType !== 'mqtt_bridge' && sourceType !== 'mqtt_broker') {
      surfaces.push({
        key: 'configuration',
        label: t(DEVICE_CONFIGURATION_NAV_ENTRY.labelKey, DEVICE_CONFIGURATION_NAV_ENTRY.fallback),
        path: `${base}/configuration`,
        items: configurationNavItems(t, {
          showFirmware: settingsOptions.isAdmin && settingsOptions.firmwareOtaEnabled === true,
        }),
      });
    }
    surfaces.push({
      key: 'automation',
      label: t('nav.automation', 'Automation'),
      path: `${base}/automation`,
      items: automationNavItems(t),
    });
    surfaces.push({
      key: 'notifications',
      label: t('nav.notifications', 'Notifications'),
      path: `${base}/notifications`,
      items: notificationsNavItems(t),
    });
    if (canUseAdmin) {
      surfaces.push({
        key: 'admin',
        label: t('nav.admin_commands', 'Admin'),
        path: `${base}/admin`,
        items: adminCommandsNavItems(t),
      });
    }
  }

  surfaces.push({
    key: 'global-settings',
    label: t(GLOBAL_SETTINGS_NAV_ENTRY.labelKey, GLOBAL_SETTINGS_NAV_ENTRY.fallback),
    path: '/settings',
    items: settingsNavItems(t, { ...settingsOptions, mode: 'global' }),
  });

  return surfaces.filter((surface) => surface.items.length > 0);
}
