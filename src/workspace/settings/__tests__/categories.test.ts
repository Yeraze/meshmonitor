/**
 * The settings categories (Task 5.2). The extra test of the brief: every
 * section a power user finds today (`configurationNavItems` and
 * `settingsNavItems(mode: 'source')`) maps to exactly one category, so nothing
 * is lost (spec §2).
 */
import { describe, it, expect } from 'vitest';
import type { TFunction } from 'i18next';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { configurationNavItems, meshcoreConfigurationNavItems, settingsNavItems } from '../../../components/search/configSections';
import {
  CATEGORIES,
  MESHCORE_CATEGORIES,
  SECTION_TO_CATEGORY,
  categoryById,
  categoryIndex,
  readOnlyFor,
  moduleAvailable,
  resolveSettingsPath,
  visibleCategories,
  type GateCtx,
} from '../categories';
import { g2DeviceConfig } from '../../__fixtures__/deviceConfig';
import { MESHCORE_SECTION_TO_CATEGORY } from '../../meshcore/settings/meshcoreSearch';

// The Meshtastic family's pages; a MeshCore page may share an id with one (Task 7.4).
const MESHTASTIC = CATEGORIES.filter((c) => !c.sourceTypes.includes('meshcore') && !c.sourceTypes.includes('reticulum'));

const keyOnly = ((key: string) => key) as unknown as TFunction;
const en = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../../../public/locales/en.json'), 'utf8'),
) as Record<string, string>;

/** Every source-mode section, with every gate open, on each device type the frame serves. */
const todaySections = [
  ...configurationNavItems(keyOnly, { showFirmware: true }),
  ...['meshtastic_tcp', 'mqtt_broker', 'mqtt_bridge'].flatMap((sourceType) =>
    settingsNavItems(keyOnly, {
      mode: 'source',
      isAdmin: true,
      canWriteSettings: true,
      sourceType,
      canReadSources: true,
      canReadConfiguration: true,
    }),
  ),
].map((i) => i.id);

const ctx = (over: Partial<GateCtx> = {}): GateCtx => ({
  sourceId: 's1',
  sourceType: 'meshtastic_tcp',
  isAdmin: true,
  isAuthenticated: true,
  firmwareOtaEnabled: true,
  hasPermission: () => true,
  ...over,
});

describe('categories', () => {
  it('every configurationNavItems and settingsNavItems(source) id maps to exactly one CategoryDef', () => {
    const ids = MESHTASTIC.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const section of new Set(todaySections)) {
      const target = SECTION_TO_CATEGORY[section];
      expect(target, section).toBeDefined();
      expect(MESHTASTIC.filter((c) => c.id === target), section).toHaveLength(1);
    }
  });

  it('every MeshCore Device Configuration section maps to exactly one MeshCore page; ids are unique per device type (Task 7.4)', () => {
    const ids = MESHCORE_CATEGORIES.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    const all = meshcoreConfigurationNavItems(keyOnly, {
      isCompanion: true, showChannels: true, showContactSync: true, showConsole: true, showObserver: true,
      showDangerZone: true, showBackups: true, showRepeaterSettings: true, showRepeaterClock: true,
    });
    for (const s of all) {
      expect(MESHCORE_CATEGORIES.filter((c) => c.id === MESHCORE_SECTION_TO_CATEGORY[s.id]), s.id).toHaveLength(1);
    }
    // A shared id resolves to the Meshtastic page for every caller that does not name the device type.
    expect(categoryById('channels')?.sourceTypes).toEqual(['meshtastic_tcp']);
  });

  it('a MeshCore device lists its pages by role (today\'s sections)', () => {
    const mc = (meshcore?: GateCtx['meshcore'], over: Partial<GateCtx> = {}) =>
      visibleCategories(ctx({ sourceType: 'meshcore', meshcore, ...over })).map((c) => c.id);
    const companion = mc({ deviceType: 1, advType: 1 });
    expect(companion).toEqual([
      'name', 'location', 'radio', 'tx-power', 'telemetry', 'path-scope', 'sender-names', 'channels', 'contacts', 'observer', 'console', 'maintenance',
      'connection', 'receive-only', 'reactions', 'required-repeaters', 'corescope', 'regions', 'display', 'filters', 'notifications',
    ]);
    const repeater = mc({ deviceType: 2, advType: 2 });
    expect(repeater).toContain('adverts');
    expect(repeater).toContain('clock');
    expect(repeater).not.toContain('channels');
    expect(repeater).not.toContain('path-scope');
    // On a remote target only the target's pages.
    expect(mc({ deviceType: 1 }, { remote: true })).toEqual(['node-settings', 'console']);
    // A repeater has Access as its own page, and no Regions (today: a Companion only).
    expect(repeater).toContain('access');
    expect(repeater).not.toContain('regions');
    // An unknown role offers only the pages every role has: never one a repeater lacks.
    const unknown = mc(undefined);
    expect(unknown.filter((id) => !repeater.includes(id))).toEqual([]);
    expect(unknown).not.toContain('adverts');
    // settings:read without configuration:read keeps Contacts (today's Settings tab keeps the device actions).
    const settingsOnly = mc({ deviceType: 1 }, { hasPermission: (r) => r === 'settings' });
    expect(settingsOnly).toContain('contacts');
    expect(settingsOnly).not.toContain('radio');
    // Notifications is gated as the other families' (signed in, messages:read here), not on settings:read.
    expect(settingsOnly).not.toContain('notifications');
    const messagesOnly = mc({ deviceType: 1 }, { isAdmin: false, hasPermission: (r, _a, o) => r === 'messages' && o?.sourceId === 's1' });
    expect(messagesOnly).toEqual(['notifications']);
    // CoreScope is for admins only, whatever else is granted (#7015).
    expect(mc({ deviceType: 1 }, { isAdmin: false })).not.toContain('corescope');
    expect(mc({ deviceType: 1 }, { isAuthenticated: false })).not.toContain('notifications');
  });

  it('every category holds at least one of today\'s sections (no empty page)', () => {
    const held = new Set(Object.values(SECTION_TO_CATEGORY));
    // The remote-only pages hold Admin Commands' sections, which these catalogues do not list (Task 5.9).
    expect(MESHTASTIC.filter((c) => !held.has(c.id) && c.remote !== 'only').map((c) => c.id)).toEqual([]);
    expect(CATEGORIES.filter((c) => c.remote === 'only').map((c) => c.id)).toEqual(['node-management', 'remote-console', 'node-settings']);
  });

  it('a Reticulum node has LXMF identity, RNode radio in own mode only (Task 7.6), Notifications when signed in, and its blocked list', () => {
    const rns = (mode: string, isAuthenticated = true) =>
      visibleCategories(ctx({ sourceType: 'reticulum', reticulum: { mode }, isAuthenticated })).map((c) => c.id);
    expect(rns('own')).toEqual(['lxmf-identity', 'rnode', 'notifications', 'blocked']);
    expect(rns('attach')).toEqual(['lxmf-identity', 'notifications', 'blocked']);
    expect(rns('tcp_peer')).toEqual(['lxmf-identity', 'notifications', 'blocked']);
    expect(rns('attach', false)).toEqual(['lxmf-identity', 'blocked']);
    const asked: unknown[] = [];
    visibleCategories(ctx({ sourceType: 'reticulum', hasPermission: (r, a, o) => { asked.push([r, a, o]); return r !== 'messages'; } }));
    expect(asked).toContainEqual(['messages', 'read', { sourceId: 's1' }]);
  });

  it('Notifications need messages read on this source (its preferences route), on a radio, a broker and a Reticulum node', () => {
    for (const sourceType of ['meshtastic_tcp', 'mqtt_broker', 'reticulum']) {
      const ids = (hasPermission: GateCtx['hasPermission'], isAdmin = false) =>
        visibleCategories(ctx({ sourceType, isAdmin, hasPermission })).map((c) => c.id);
      expect(ids(() => true, true)).toContain('notifications');
      expect(ids((r, a, o) => r === 'messages' && a === 'read' && (o as { sourceId?: string })?.sourceId === 's1')).toContain('notifications');
      expect(ids((r) => r !== 'messages')).not.toContain('notifications');
    }
  });

  it('every label has an English string', () => {
    expect(CATEGORIES.filter((c) => !en[c.labelKey]).map((c) => c.labelKey)).toEqual([]);
  });

  it('a radio sees On the radio and In MeshMonitor; a broker only In MeshMonitor; a bridge also its setup and coverage', () => {
    const radio = visibleCategories(ctx()).map((c) => c.id);
    expect(radio.slice(0, 4)).toEqual(['identity', 'lora', 'channels', 'security']);
    expect(radio).toContain('maintenance/firmware');
    expect(radio).not.toContain('mqtt-bridge');
    expect(radio).not.toContain('coverage-recording');
    const broker = visibleCategories(ctx({ sourceType: 'mqtt_broker' })).map((c) => c.id);
    expect(broker).toEqual(['node-display', 'telemetry', 'notifications', 'packet-monitor', 'data', 'coverage-recording', 'anonymous-viewers', 'mqtt-native-send']);
    const bridge = visibleCategories(ctx({ sourceType: 'mqtt_bridge' })).map((c) => c.id);
    expect(bridge[0]).toBe('mqtt-bridge');
    expect(bridge).toContain('coverage-recording');
  });

  it('follows today\'s gates', () => {
    // Firmware: an admin, on an install with OTA on.
    expect(visibleCategories(ctx({ firmwareOtaEnabled: false })).map((c) => c.id)).not.toContain('maintenance/firmware');
    expect(visibleCategories(ctx({ isAdmin: false })).map((c) => c.id)).not.toContain('maintenance/firmware');
    // configuration:read only: the radio and PKI DMs (today in Configuration for them); Notifications also need messages read.
    const configOnly = visibleCategories(ctx({ hasPermission: (r) => r === 'configuration' })).map((c) => c.id);
    expect(configOnly).toContain('lora');
    expect(configOnly.filter((id) => CATEGORIES.find((c) => c.id === id)!.scope !== 'radio')).toEqual(['pki-dm']);
    // A bridge viewer with sources:read only keeps the bridge setup; send over MQTT also needs messages:read.
    expect(visibleCategories(ctx({ sourceType: 'mqtt_bridge', isAuthenticated: false, hasPermission: (r) => r === 'sources' })).map((c) => c.id))
      .toEqual(['mqtt-bridge']);
    expect(visibleCategories(ctx({ sourceType: 'mqtt_bridge', isAuthenticated: false, hasPermission: (r) => r === 'sources' || r === 'messages' })).map((c) => c.id))
      .toEqual(['mqtt-bridge', 'mqtt-native-send']);
    // The per-source check is asked for this source.
    const asked: unknown[] = [];
    visibleCategories(ctx({ hasPermission: (r, a, o) => { asked.push([r, a, o]); return false; } }));
    expect(asked).toContainEqual(['configuration', 'read', { sourceId: 's1' }]);
  });

  it.each([
    ['', {}],
    ['lora', { categoryId: 'lora' }],
    ['modules/mqtt', { categoryId: 'modules/mqtt' }],
    ['channels/2', { categoryId: 'channels', sub: '2' }],
    ['device', { group: 'device' }],
    ['modules', { group: 'modules' }],
    ['nope', { sub: 'nope' }],
  ])('/settings/%s resolves', (rest, want) => {
    expect(resolveSettingsPath(rest)).toMatchObject({ sub: '', ...want });
  });

  it('module availability reads today\'s gates and fails open', () => {
    const s = g2DeviceConfig.supportedModules;
    expect(moduleAvailable('modules/audio', s)).toBe(false);
    expect(moduleAvailable('modules/tak', s)).toBe(false);
    expect(moduleAvailable('modules/mqtt', s)).toBe(true);
    expect(moduleAvailable('modules/neighbor', s)).toBe(true);
    expect(moduleAvailable('modules/statusmessage', { ...s, statusmessage: false })).toBe(false);
    expect(moduleAvailable('modules/audio', null)).toBe(true);
  });

  describe('View only follows the grant each category saves with', () => {
    const only = (...grants: string[]) => ((r: string, a: string) => grants.includes(`${r}:${a}`)) as GateCtx['hasPermission'];
    const ro = (id: string, ...grants: string[]) => readOnlyFor(categoryById(id), only(...grants), 's1');

    it('radio categories and group indexes: configuration:write', () => {
      expect(ro('lora', 'settings:write')).toBe(true);
      expect(ro('lora', 'configuration:write')).toBe(false);
      expect(readOnlyFor(undefined, only('configuration:write'), 's1')).toBe(false);
    });

    it('pki-dm saves with configuration:write, not settings:write', () => {
      expect(ro('pki-dm', 'settings:write')).toBe(true);
      expect(ro('pki-dm', 'configuration:write')).toBe(false);
    });

    it('the bridge setup uses the sources grant', () => {
      expect(ro('mqtt-bridge', 'settings:write', 'configuration:write')).toBe(true);
      expect(ro('mqtt-bridge', 'sources:write')).toBe(false);
    });

    it('send over MQTT uses the sources grant, as its section does', () => {
      expect(ro('mqtt-native-send', 'sources:write')).toBe(false);
      expect(ro('mqtt-native-send', 'settings:write')).toBe(true);
    });

    it('notifications are the viewer\'s own, never View only', () => {
      expect(ro('notifications')).toBe(false);
    });

    it('other MeshMonitor categories: settings:write', () => {
      expect(ro('node-display', 'configuration:write')).toBe(true);
      expect(ro('node-display', 'settings:write')).toBe(false);
    });
  });

  it('categoryIndex lists every category with today\'s keywords', () => {
    const index = categoryIndex();
    const ids = index.map((e) => e.id);
    // One entry per id: Meshtastic's where a MeshCore page shares it (channels, telemetry, notifications).
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.slice(0, 4)).toEqual(['identity', 'lora', 'channels', 'security']);
    expect(ids).toEqual(expect.arrayContaining(['name', 'radio', 'path-scope', 'maintenance', 'console', 'access', 'regions', 'display']));
    expect(index.find((e) => e.id === 'channels')?.keywords).toContain('psk');
    expect(index.find((e) => e.id === 'lora')?.keywords).toContain('region');
    expect(index.find((e) => e.id === 'data')?.keywords).toEqual(expect.arrayContaining(['layout', 'purge']));
  });
});
