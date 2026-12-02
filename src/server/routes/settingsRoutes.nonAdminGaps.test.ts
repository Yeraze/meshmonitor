/**
 * Non-admin settings gaps (#6647).
 *
 *  - N22: `scriptUpdateSources` and the global database-maintenance keys are
 *    admin-only. A non-admin `settings:write` save drops them silently.
 *  - N21: a non-admin `DELETE /api/settings` resets only what a non-admin save
 *    could write. Secret, admin-only and global-only keys (and internal rows
 *    outside the allowlist) survive.
 *  - N29: `GET /api/settings?sourceId=X` merges X's own rows in full only for a
 *    caller with `settings:read` on X. Everyone else gets the global map plus
 *    the viewer display keys.
 *
 * Real session, real auth middleware, real permission rows (route harness).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import settingsRoutes from './settingsRoutes.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';

const NEW_ADMIN_ONLY = {
  scriptUpdateSources: '{"evil.py":"https://attacker.example/evil.py"}',
  maintenanceEnabled: 'true',
  maintenanceTime: '00:01',
  messageRetentionDays: '1',
  tracerouteRetentionDays: '1',
  routeSegmentRetentionDays: '1',
  neighborInfoRetentionDays: '1',
  auditLogRetentionDays: '1',
  meshcoreCliHistoryRetentionDays: '1',
};

describe('/api/settings — non-admin gaps (#6647)', () => {
  let harness: RouteTestHarness;
  const globalKeysToClean = new Set<string>();

  beforeEach(async () => {
    harness = await createRouteTestApp({
      mount: (app) => app.use('/api/settings', settingsRoutes),
    });
  });

  afterEach(async () => {
    for (const k of globalKeysToClean) {
      await harness.db.settings.deleteSetting(k).catch(() => {});
    }
    globalKeysToClean.clear();
    await harness.db.settings.deleteSourceSettings(harness.sourceA).catch(() => {});
    await harness.db.settings.deleteSourceSettings(harness.sourceB).catch(() => {});
    await harness.revokeAll(harness.anonymous.id);
    await harness.cleanup();
  });

  async function seedGlobal(kv: Record<string, string>): Promise<void> {
    for (const [k, v] of Object.entries(kv)) {
      globalKeysToClean.add(k);
      await harness.db.settings.setSetting(k, v);
    }
  }

  describe('N22: script sources and maintenance keys are admin-only', () => {
    it('a non-admin settings:write save drops them and still succeeds', async () => {
      await seedGlobal({ scriptUpdateSources: '{}', maintenanceEnabled: 'false', messageRetentionDays: '30' });
      globalKeysToClean.add('maxNodeAgeHours');
      Object.keys(NEW_ADMIN_ONLY).forEach((k) => globalKeysToClean.add(k));
      await harness.grant(harness.limited.id, 'settings', 'write', harness.sourceA);
      const user = await harness.loginAs(harness.limited);

      const res = await user.post('/api/settings').send({ ...NEW_ADMIN_ONLY, maxNodeAgeHours: '48' });

      expect(res.status).toBe(200);
      expect(await harness.db.settings.getSetting('scriptUpdateSources')).toBe('{}');
      expect(await harness.db.settings.getSetting('maintenanceEnabled')).toBe('false');
      expect(await harness.db.settings.getSetting('messageRetentionDays')).toBe('30');
      expect(await harness.db.settings.getSetting('auditLogRetentionDays')).toBeNull();
      // The rest of the save still lands.
      expect(await harness.db.settings.getSetting('maxNodeAgeHours')).toBe('48');
    });

    it('an admin may set them', async () => {
      Object.keys(NEW_ADMIN_ONLY).forEach((k) => globalKeysToClean.add(k));
      const admin = await harness.loginAs(harness.admin);

      const res = await admin.post('/api/settings').send({ maintenanceEnabled: 'true', messageRetentionDays: '14' });

      expect(res.status).toBe(200);
      expect(await harness.db.settings.getSetting('maintenanceEnabled')).toBe('true');
      expect(await harness.db.settings.getSetting('messageRetentionDays')).toBe('14');
    });
  });

  // #6647 follow-up: every other global sweep that trims all sources' rows.
  // One key family per entry: packet log, MQTT packet log, ok_to_mqtt
  // violations, MeshCore packet log, MeshCore trails, and the coverage /
  // direct-RF windows (global-only, so already dropped for non-admins).
  const GLOBAL_SWEEP_KEYS: Record<string, string> = {
    packet_log_max_count: '100',
    packet_log_max_age_hours: '1',
    mqtt_packet_log_max_count: '100',
    mqtt_packet_log_max_age_hours: '1',
    mqtt_oktomqtt_violation_retention_days: '1',
    mqtt_oktomqtt_violation_max_count: '1',
    meshcore_packet_log_max_count: '100',
    meshcore_mqtt_packet_log_max_count: '100',
    meshcore_packet_log_max_age_hours: '1',
    meshcore_position_history_retention_days: '1',
    coverage_retention_days: '1',
    direct_rf_contacts_retention_days: '1',
  };
  const STORED = '999';

  describe('global retention sweeps are admin-only (#6647 follow-up)', () => {
    it('a non-admin settings:write save drops every sweep key and still succeeds', async () => {
      await seedGlobal(Object.fromEntries(Object.keys(GLOBAL_SWEEP_KEYS).map((k) => [k, STORED])));
      globalKeysToClean.add('maxNodeAgeHours');
      await harness.grant(harness.limited.id, 'settings', 'write', harness.sourceA);
      const user = await harness.loginAs(harness.limited);

      const res = await user.post('/api/settings').send({ ...GLOBAL_SWEEP_KEYS, maxNodeAgeHours: '48' });

      expect(res.status).toBe(200);
      for (const key of Object.keys(GLOBAL_SWEEP_KEYS)) {
        expect(await harness.db.settings.getSetting(key), key).toBe(STORED);
      }
      expect(await harness.db.settings.getSetting('maxNodeAgeHours')).toBe('48');
    });

    it('an admin may set them', async () => {
      Object.keys(GLOBAL_SWEEP_KEYS).forEach((k) => globalKeysToClean.add(k));
      const admin = await harness.loginAs(harness.admin);

      const res = await admin.post('/api/settings').send(GLOBAL_SWEEP_KEYS);

      expect(res.status).toBe(200);
      for (const [key, value] of Object.entries(GLOBAL_SWEEP_KEYS)) {
        expect(await harness.db.settings.getSetting(key), key).toBe(value);
      }
    });

    it('a non-admin reset keeps them', async () => {
      await seedGlobal(Object.fromEntries(Object.keys(GLOBAL_SWEEP_KEYS).map((k) => [k, STORED])));
      await harness.grant(harness.limited.id, 'settings', 'write', harness.sourceA);
      const user = await harness.loginAs(harness.limited);

      const res = await user.delete('/api/settings');

      expect(res.status).toBe(200);
      for (const key of Object.keys(GLOBAL_SWEEP_KEYS)) {
        expect(await harness.db.settings.getSetting(key), key).toBe(STORED);
      }
    });
  });

  describe('N21: a non-admin reset keeps protected keys', () => {
    it('keeps secret, admin-only, global-only and internal rows; resets the rest', async () => {
      await seedGlobal({
        vapid_private_key: 'private',
        publicInstanceModeEnabled: 'true',
        scriptUpdateSources: '{"a.py":"https://example.test/a.py"}',
        maintenanceEnabled: 'true',
        system_backup_enabled: 'true',
        maxNodeAgeHours: '72',
      });
      await harness.db.settings.setSourceSettings(harness.sourceA, {
        walkaboutHostGps: '10.0.0.5:2947',
        maxNodeAgeHours: '12',
      });
      await harness.db.settings.setSourceSettings(harness.sourceB, { maxNodeAgeHours: '6' });
      await harness.grant(harness.limited.id, 'settings', 'write', harness.sourceA);
      const user = await harness.loginAs(harness.limited);

      const res = await user.delete('/api/settings');

      expect(res.status).toBe(200);
      expect(await harness.db.settings.getSetting('vapid_private_key')).toBe('private');
      expect(await harness.db.settings.getSetting('publicInstanceModeEnabled')).toBe('true');
      expect(await harness.db.settings.getSetting('scriptUpdateSources')).toBe('{"a.py":"https://example.test/a.py"}');
      expect(await harness.db.settings.getSetting('maintenanceEnabled')).toBe('true');
      expect(await harness.db.settings.getSetting('system_backup_enabled')).toBe('true');
      // An ordinary global key is reset.
      expect(await harness.db.settings.getSetting('maxNodeAgeHours')).toBeNull();

      const sourceA = await harness.db.settings.getSourceSettings(harness.sourceA);
      expect(sourceA.walkaboutHostGps).toBe('10.0.0.5:2947');
      expect(sourceA.maxNodeAgeHours).toBeUndefined();
      // A source the caller cannot write is untouched.
      const sourceB = await harness.db.settings.getSourceSettings(harness.sourceB);
      expect(sourceB.maxNodeAgeHours).toBe('6');
    });

    it('an admin reset still clears everything', async () => {
      await seedGlobal({ scriptUpdateSources: '{}', maintenanceEnabled: 'true' });
      const admin = await harness.loginAs(harness.admin);

      expect((await admin.delete('/api/settings')).status).toBe(200);
      expect(await harness.db.settings.getSetting('scriptUpdateSources')).toBeNull();
      expect(await harness.db.settings.getSetting('maintenanceEnabled')).toBeNull();
    });
  });

  describe('N29: per-source rows need settings:read on that source', () => {
    beforeEach(async () => {
      await harness.db.settings.setSourceSettings(harness.sourceA, {
        autoAckMessage: 'private ack text',
        maxNodeAgeHours: '12',
        telemetryFavorites: '[]',
      });
    });

    it('an anonymous viewer gets the display keys but not the automation config', async () => {
      const anon = await harness.loginAs(null);

      const res = await anon.get(`/api/settings?sourceId=${harness.sourceA}`);

      expect(res.status).toBe(200);
      expect(res.body.autoAckMessage).toBeUndefined();
      expect(res.body.maxNodeAgeHours).toBe('12');
      expect(res.body.telemetryFavorites).toBe('[]');
    });

    it('the global view still loads for an anonymous viewer', async () => {
      await seedGlobal({ maxNodeAgeHours: '24' });
      const anon = await harness.loginAs(null);

      const res = await anon.get('/api/settings');

      expect(res.status).toBe(200);
      expect(res.body.maxNodeAgeHours).toBe('24');
    });

    it('settings:read on another source does not unlock this one', async () => {
      await harness.grant(harness.limited.id, 'settings', 'read', harness.sourceB);
      const user = await harness.loginAs(harness.limited);

      const res = await user.get(`/api/settings?sourceId=${harness.sourceA}`);

      expect(res.status).toBe(200);
      expect(res.body.autoAckMessage).toBeUndefined();
      expect(res.body.maxNodeAgeHours).toBe('12');
    });

    it('settings:read on the source returns its full rows', async () => {
      await harness.grant(harness.limited.id, 'settings', 'read', harness.sourceA);
      const user = await harness.loginAs(harness.limited);

      const res = await user.get(`/api/settings?sourceId=${harness.sourceA}`);

      expect(res.status).toBe(200);
      expect(res.body.autoAckMessage).toBe('private ack text');
      expect(res.body.maxNodeAgeHours).toBe('12');
    });

    it('an anonymous account granted settings:read on the source sees the full rows', async () => {
      await harness.grant(harness.anonymous.id, 'settings', 'read', harness.sourceA);
      const anon = await harness.loginAs(null);

      const res = await anon.get(`/api/settings?sourceId=${harness.sourceA}`);

      expect(res.body.autoAckMessage).toBe('private ack text');
    });

    it('an admin sees the full rows', async () => {
      const admin = await harness.loginAs(harness.admin);
      const res = await admin.get(`/api/settings?sourceId=${harness.sourceA}`);
      expect(res.body.autoAckMessage).toBe('private ack text');
    });
  });
});
