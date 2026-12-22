/**
 * Per device type: which of today's tabs each Workspace entry leads to, and
 * today's words for a device's state. Shared by the sidebar, the phone tab bar,
 * the switcher and the You page.
 */
import type { TFunction } from 'i18next';
import { useAuth } from '../../contexts/AuthContext';
import { hasDeviceConfigurationPage } from '../../components/search/configSections';
import { visibleCategories } from '../settings/categories';
import { visibleMeshCoreViews, type MeshCoreView } from '../../components/MeshCore/meshCoreViewAccess';
import type { ResourceType } from '../../types/permission';
import { useChannelDatabaseEntries } from '../chat/useChannelDatabaseEntries';
import type { WorkspaceSource } from './useWorkspaceSources';
import { isMeshCoreMqttFedSourceType } from '../../utils/meshcoreSourceTypes';

/** Tab per tool row, by source type; null: the type has no such tab. Meshtastic `dms` is the Workspace inbox (Task 2.6), `map` the Workspace device map (Task 3.1), `tools` the Tools page (Task 8.5). */
export const TOOL_TABS: Record<'meshtastic' | 'meshcore' | 'reticulum', Record<string, string | null>> = {
  meshtastic: { map: 'map', nodes: 'nodes', dashboard: 'dashboard', automation: 'automation', config: 'settings', tools: 'tools', channels: 'channels', dms: 'dms' },
  meshcore: { map: 'map', nodes: 'nodes', dashboard: 'telemetry', automation: 'automations', config: 'configuration', tools: 'info', channels: 'channels', dms: 'dms' },
  reticulum: { map: 'map', nodes: 'destinations', dashboard: null, automation: null, config: 'configuration', tools: 'info', channels: null, dms: 'dms' },
};

export function familyOf(type: string): 'meshtastic' | 'meshcore' | 'reticulum' {
  if (type === 'meshcore') return 'meshcore';
  if (type === 'reticulum') return 'reticulum';
  return 'meshtastic';
}

/** Sources that Classic serves with App (Meshtastic TCP and the MQTT types): the Workspace chat's scope. */
export function isMeshtasticFamily(type: string): boolean {
  return familyOf(type) === 'meshtastic' && !isMeshCoreMqttFedSourceType(type);
}

/** App's message gate (App.tsx canSearch): messages:read or any channel_N:read on the device. */
export function canReadMessages(hasPermission: ReturnType<typeof useAuth>['hasPermission'], sourceId: string): boolean {
  return ['messages', ...Array.from({ length: 8 }, (_, i) => `channel_${i}`)].some((r) =>
    hasPermission(r as ResourceType, 'read', { sourceId }),
  );
}

/**
 * The Activity feed's protocol for a device type, or null where it has none.
 * `GET /api/sources/:id/activity` serves the Meshtastic family and a
 * device-backed MeshCore node (a MeshCore MQTT feed has no own node, so no
 * replies to it); it has no Reticulum query yet, so Reticulum has no feed.
 */
export type ActivityProtocol = 'meshtastic' | 'meshcore';

export function activityProtocolOf(type: string): ActivityProtocol | null {
  if (isMeshtasticFamily(type)) return 'meshtastic';
  if (type === 'meshcore') return 'meshcore';
  return null;
}

/** Activity's tab and bell: a type with a feed, and the message gate (the server's rule for both protocols). */
export function canOpenActivity(
  hasPermission: ReturnType<typeof useAuth>['hasPermission'],
  source: { id: string; type: string },
): boolean {
  return activityProtocolOf(source.type) !== null && canReadMessages(hasPermission, source.id);
}

/** Today's words for a device's state. */
export function statusLabel(t: TFunction, status: WorkspaceSource['status']): string {
  return {
    connected: t('source.status_connected'),
    connecting: t('source.status_connecting'),
    offline: t('source.status_disconnected'),
    disabled: t('source.status_disabled'),
  }[status];
}

/**
 * Receive-only: MQTT ingest with no radio of its own (unless it may send over MQTT, #4305: `sending`
 * from useMqttSendingIds), or a MeshCore node set never to transmit.
 */
export const isReceiveOnly = (s: WorkspaceSource, sending: ReadonlySet<string>) =>
  (s.type === 'mqtt_broker' && !sending.has(s.id)) || isMeshCoreMqttFedSourceType(s.type) || s.radio?.receiveOnly === true;

/** The Overview's status line: "All devices · 4 of 5 connected", over the enabled devices the viewer can read. */
export function overviewStatus(t: TFunction, sources: WorkspaceSource[]): string {
  const enabled = sources.filter((s) => s.status !== 'disabled');
  return t('workspace.overview.status', { connected: enabled.filter((s) => s.status === 'connected').length, total: enabled.length });
}

/** The view gate each entry shares with MeshCore's tabs. */
const GATE: Record<string, MeshCoreView> = {
  map: 'nodes', nodes: 'nodes', dashboard: 'telemetry', automation: 'automations', config: 'configuration',
  tools: 'info', channels: 'channels', dms: 'dms',
};

/**
 * Where each device entry (a `TOOL_TABS` key) leads for this viewer, or null
 * when the device type has no such tab or the viewer may not open it: the same
 * gates as MeshCore's tabs (`visibleMeshCoreViews`; DMs need messages:read).
 * A Meshtastic-family device's Channels follow Classic's Channels tab instead
 * (App.tsx `hasAnyChannelPermission`): any `channel_N:read`, or a readable
 * Channel Database entry, which is fetched only when no slot is readable.
 * Shared by the desktop sidebar, the phone tab bar and the device Home.
 */
export function useDeviceTab(source: WorkspaceSource | null | undefined): (key: string) => string | null {
  const { authStatus, hasPermission } = useAuth();
  const meshtastic = !!source && isMeshtasticFamily(source.type);
  const anySlot =
    !!source &&
    meshtastic &&
    Array.from({ length: 8 }, (_, i) => `channel_${i}` as ResourceType).some((r) => hasPermission(r, 'read', { sourceId: source.id }));
  const { entries } = useChannelDatabaseEntries(meshtastic && !anySlot);
  if (!source) return () => null;
  const base = `/source/${encodeURIComponent(source.id)}`;
  const family = familyOf(source.type);
  const visible = visibleMeshCoreViews({
    canRead: (resource) => hasPermission(resource, 'read', { sourceId: source.id }),
    isAuthenticated: authStatus?.authenticated ?? false,
  });
  // Firmware is the only category behind the OTA flag, and it also needs Configuration, which Identity needs alone:
  // the list is empty or not without it, so the shell does not read /api/health for it.
  const settingsCategories = meshtastic
    ? visibleCategories({
        sourceId: source.id,
        sourceType: source.type,
        isAdmin: authStatus?.user?.isAdmin === true,
        isAuthenticated: authStatus?.authenticated === true,
        firmwareOtaEnabled: false,
        hasPermission,
      })
    : [];
  return (key) => {
    if (isMeshCoreMqttFedSourceType(source.type)) return key === 'map' ? base : null;
    if (key === 'automation' && source.type === 'mqtt_bridge') return null;
    // The Settings route serves a Meshtastic-family device's settings frame, an MQTT broker's or bridge's too, and lists the
    // categories the viewer may open there: the row shows where that list is not empty (the route's own rule).
    if (key === 'config' && family === 'meshtastic') return settingsCategories.length > 0 ? `${base}/settings` : null;
    if (key === 'channels' && meshtastic) return anySlot || entries.length > 0 ? `${base}/channels` : null;
    // Tools (q1, Task 8.5): Info, Packet monitor and Security, each under today's tab gate.
    if (key === 'tools' && family === 'meshtastic') {
      return (['info', 'packetmonitor', 'security'] as const).some((r) => hasPermission(r, 'read', { sourceId: source.id })) ? `${base}/tools` : null;
    }
    const name = TOOL_TABS[family][key];
    return name && visible.includes(GATE[key]) ? `${base}/${name}` : null;
  };
}

/**
 * A Meshtastic-family device's settings row reads Device Configuration where the viewer can open the radio's own
 * configuration there, and Settings where its pages are MeshMonitor's only (an MQTT broker or bridge, or a viewer
 * with Settings but not Configuration).
 */
export function hasRadioConfiguration(hasPermission: ReturnType<typeof useAuth>['hasPermission'], source: { id: string; type: string }): boolean {
  return hasDeviceConfigurationPage(source.type) && hasPermission('configuration', 'read', { sourceId: source.id });
}

/**
 * Where a device square (rail or switcher) leads from `pathname`: while in a
 * device's settings, the same settings page on the other device, which opens
 * its first category if it lacks this one (Task 5.2); otherwise the device.
 */
export function deviceSquarePath(pathname: string, current: { type: string } | undefined, target: { id: string; type: string }): string {
  const device = `/source/${encodeURIComponent(target.id)}`;
  const settings = pathname.match(/^\/source\/[^/]+\/(settings(?:\/.*)?)$/);
  return settings && current && isMeshtasticFamily(current.type) && isMeshtasticFamily(target.type) ? `${device}/${settings[1]}` : device;
}
