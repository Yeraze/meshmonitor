/**
 * Settings Routes Unit Tests
 *
 * NOTE (PHASE6 spec §6.4, #4416): this suite mocks `checkPermissionAsync`
 * directly (see the `vi.mock('../../services/database.js', ...)` below), so
 * it cannot detect any defect in how 'settings' is classified as sourcey vs.
 * global — the mock IS the thing under test here, not the real per-source
 * scoping logic. It legitimately covers handler logic (validation, callbacks,
 * envelope shape) but carries no authz coverage. For real per-source
 * settings:write scoping/isolation coverage against the actual
 * checkPermissionAsync, see `settingsRoutes.perSource.test.ts`
 * (createRouteTestApp-based). Not converted to the harness here — CLAUDE.md:
 * legacy tests convert opportunistically, not as a mass rewrite.
 */

import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';
import express, { Express } from 'express';
import session from 'express-session';
import request from 'supertest';
import settingsRoutes, {
  setSettingsCallbacks,
  validateTileUrl,
  validateCustomTilesets,
  validateAppriseProbeUrl,
  MAX_APPRISE_PROBE_URL_LENGTH,
} from './settingsRoutes.js';
import databaseService from '../../services/database.js';

vi.mock('../../services/database.js', () => ({
  default: {
    settings: {
      getAllSettings: vi.fn(),
      setSettings: vi.fn(),
      getSetting: vi.fn(),
      deleteAllSettings: vi.fn(),
      setSourceSettings: vi.fn(),
      getSettingForSource: vi.fn(),
    },
    auditLogAsync: vi.fn(),
    drizzleDbType: 'sqlite',
    findUserByIdAsync: vi.fn(),
    findUserByUsernameAsync: vi.fn(),
    checkPermissionAsync: vi.fn(),
    getUserPermissionSetAsync: vi.fn(),
  }
}));

// Mock securityDigestService
vi.mock('../services/securityDigestService.js', () => ({
  securityDigestService: {
    generateDigest: vi.fn().mockResolvedValue(undefined),
  }
}));

// The Apprise probe now runs the target URL through the SSRF guard (SSRF-04,
// issue #6079), which resolves the host via DNS. The test hostnames are not
// real, so stub the resolver to a public IP; the guard then passes through to
// the stubbed `fetch` these tests assert on. `localhost` resolves to this same
// public IP, which is fine — allowLoopback is irrelevant once it is public.
vi.mock('node:dns/promises', () => ({
  lookup: vi.fn().mockResolvedValue([{ address: '93.184.216.34', family: 4 }]),
}));

const adminUser = {
  id: 1,
  username: 'admin',
  isActive: true,
  isAdmin: true,
};

const createApp = (user: any = null, withPermission = true): Express => {
  const app = express();
  app.use(express.json());
  app.use(
    session({
      secret: 'test-secret',
      resave: false,
      saveUninitialized: false,
      cookie: { secure: false }
    })
  );

  // Mock auth
  app.use((req: any, _res: any, next: any) => {
    if (user) {
      req.user = user;
      req.session.userId = user.id;
    }
    next();
  });

  app.use('/api/settings', settingsRoutes);

  return app;
};

describe('settingsRoutes', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    const mockDb = databaseService as any;
    mockDb.findUserByIdAsync.mockResolvedValue(adminUser);
    mockDb.findUserByUsernameAsync.mockResolvedValue(null);
    mockDb.checkPermissionAsync.mockResolvedValue(true);
    mockDb.getUserPermissionSetAsync.mockResolvedValue({
      settings: { read: true, write: true },
      isAdmin: true,
    });
    mockDb.settings.getAllSettings.mockResolvedValue({
      meshName: 'TestMesh',
      maxNodeAgeHours: '24',
    });
    mockDb.settings.setSettings.mockResolvedValue(undefined);
    mockDb.settings.getSetting.mockResolvedValue(null);
    mockDb.settings.deleteAllSettings.mockResolvedValue(undefined);
    mockDb.settings.setSourceSettings.mockResolvedValue(undefined);
    mockDb.settings.getSettingForSource.mockResolvedValue(null);
    mockDb.auditLogAsync.mockResolvedValue(undefined);
  });

  describe('GET /api/settings', () => {
    it('should return all settings', async () => {
      const app = createApp(adminUser);

      const res = await request(app)
        .get('/api/settings')
        .expect(200);

      expect(res.body).toHaveProperty('meshName');
      expect(databaseService.settings.getAllSettings).toHaveBeenCalled();
    });

    it('should return settings for unauthenticated user (optionalAuth)', async () => {
      const app = createApp(null);
      (databaseService as any).findUserByIdAsync.mockResolvedValue(null);

      const res = await request(app)
        .get('/api/settings')
        .expect(200);

      expect(res.body).toHaveProperty('meshName');
    });

    it('should return 500 when database fails', async () => {
      const app = createApp(adminUser);
      (databaseService as any).settings.getAllSettings.mockRejectedValue(new Error('DB error'));

      const res = await request(app)
        .get('/api/settings')
        .expect(500);

      expect(res.body).toHaveProperty('error');
    });

    // MM-SEC-1: secret-bearing keys must be stripped from non-admin responses.
    describe('secret stripping (MM-SEC-1)', () => {
      const populateSecrets = () => {
        (databaseService as any).settings.getAllSettings.mockResolvedValue({
          meshName: 'TestMesh',
          vapid_public_key: 'BPUBLIC',
          vapid_private_key: 'PRIVATE-must-not-leak',
          vapid_subject: 'mailto:admin@x',
          securityDigestAppriseUrl: 'mailto://user:pass@smtp/',
          analyticsConfig: '{"token":"sekret"}',
          custom_api_token: 'tok-fffff',
          some_secret: 'shh',
          some_private_key: 'pk',
        });
      };

      it('strips secrets for unauthenticated callers', async () => {
        populateSecrets();
        const app = createApp(null);
        (databaseService as any).findUserByIdAsync.mockResolvedValue(null);

        const res = await request(app).get('/api/settings').expect(200);

        expect(res.body.meshName).toBe('TestMesh');
        expect(res.body.vapid_public_key).toBe('BPUBLIC');
        expect(res.body).not.toHaveProperty('vapid_private_key');
        expect(res.body).not.toHaveProperty('securityDigestAppriseUrl');
        expect(res.body).not.toHaveProperty('analyticsConfig');
        // Tail-pattern denylist
        expect(res.body).not.toHaveProperty('custom_api_token');
        expect(res.body).not.toHaveProperty('some_secret');
        expect(res.body).not.toHaveProperty('some_private_key');
      });

      it('strips secrets for authenticated non-admin callers', async () => {
        populateSecrets();
        const nonAdmin = { id: 2, username: 'viewer', isActive: true, isAdmin: false };
        // optionalAuth re-resolves the user from the session via findUserByIdAsync;
        // mock that lookup so the middleware sees the non-admin identity.
        (databaseService as any).findUserByIdAsync.mockResolvedValue(nonAdmin);
        const app = createApp(nonAdmin);

        const res = await request(app).get('/api/settings').expect(200);

        expect(res.body).not.toHaveProperty('vapid_private_key');
        expect(res.body).not.toHaveProperty('securityDigestAppriseUrl');
        expect(res.body).not.toHaveProperty('analyticsConfig');
      });

      it('returns secrets for admin callers', async () => {
        populateSecrets();
        const app = createApp(adminUser);

        const res = await request(app).get('/api/settings').expect(200);

        expect(res.body.vapid_private_key).toBe('PRIVATE-must-not-leak');
        expect(res.body.securityDigestAppriseUrl).toBe('mailto://user:pass@smtp/');
        expect(res.body.analyticsConfig).toBe('{"token":"sekret"}');
        expect(res.body.custom_api_token).toBe('tok-fffff');
      });
    });
  });

  describe('POST /api/settings', () => {
    it('should save valid settings', async () => {
      const app = createApp(adminUser);

      const res = await request(app)
        .post('/api/settings')
        .send({ meshName: 'NewMesh' })
        .expect(200);

      expect(databaseService.settings.setSettings).toHaveBeenCalled();
    });

    it('should return 401 when not authenticated', async () => {
      const app = createApp(null);
      (databaseService as any).findUserByIdAsync.mockResolvedValue(null);

      await request(app)
        .post('/api/settings')
        .send({ meshName: 'Test' })
        .expect(401);
    });

    it('should return 403 when lacking settings:write permission', async () => {
      const app = createApp({ id: 2, username: 'user', isActive: true, isAdmin: false });
      (databaseService as any).findUserByIdAsync.mockResolvedValue({
        id: 2, username: 'user', isActive: true, isAdmin: false
      });
      (databaseService as any).checkPermissionAsync.mockResolvedValue(false);
      (databaseService as any).getUserPermissionSetAsync.mockResolvedValue({
        settings: { read: true, write: false },
        isAdmin: false,
      });

      await request(app)
        .post('/api/settings')
        .send({ meshName: 'Test' })
        .expect(403);
    });

    it('should return 400 for invalid regex pattern (too long)', async () => {
      const app = createApp(adminUser);

      const res = await request(app)
        .post('/api/settings')
        .send({ autoAckRegex: 'a'.repeat(101) })
        .expect(400);

      expect(res.body.error).toContain('too long');
    });

    it('should return 400 for complex regex pattern', async () => {
      const app = createApp(adminUser);

      const res = await request(app)
        .post('/api/settings')
        .send({ autoAckRegex: '.*.*' })
        .expect(400);

      expect(res.body.error).toContain('complex');
    });

    it('should return 400 for invalid regex syntax', async () => {
      const app = createApp(adminUser);

      const res = await request(app)
        .post('/api/settings')
        .send({ autoAckRegex: '[invalid' })
        .expect(400);

      expect(res.body.error).toContain('Invalid regex');
    });

    // #3806: RE2 (server) rejects lookaround/backreferences that the browser's
    // native RegExp accepts. The handler must keep rejecting such patterns when
    // auto-ack is being enabled, but must NOT freeze the whole settings POST
    // when auto-ack is being disabled with a previously-persisted bad regex.
    describe('autoAckRegex RE2 leniency (#3806)', () => {
      it('rejects a lookaround pattern when enabling auto-ack', async () => {
        const app = createApp(adminUser);

        const res = await request(app)
          .post('/api/settings')
          .send({ autoAckEnabled: 'true', autoAckRegex: '^(?!bot)test' })
          .expect(400);

        expect(res.body.error).toMatch(/lookaround|backreference/i);
        expect(databaseService.settings.setSettings).not.toHaveBeenCalled();
      });

      it('allows toggling auto-ack OFF with a previously-persisted bad regex', async () => {
        const app = createApp(adminUser);
        // Simulate an install that already persisted an RE2-incompatible pattern.
        (databaseService as any).settings.getAllSettings.mockResolvedValue({
          meshName: 'TestMesh',
          autoAckEnabled: 'true',
          autoAckRegex: '^(?!bot)test',
        });

        // Client re-POSTs the same (unchanged) bad regex while disabling.
        await request(app)
          .post('/api/settings')
          .send({ autoAckEnabled: 'false', autoAckRegex: '^(?!bot)test' })
          .expect(200);

        expect(databaseService.settings.setSettings).toHaveBeenCalledWith(
          expect.objectContaining({ autoAckEnabled: 'false', autoAckRegex: '^(?!bot)test' })
        );
      });

      it('rejects newly changing the regex to a bad pattern even while disabled', async () => {
        const app = createApp(adminUser);
        (databaseService as any).settings.getAllSettings.mockResolvedValue({
          meshName: 'TestMesh',
          autoAckEnabled: 'false',
          autoAckRegex: '^(test|ping)',
        });

        const res = await request(app)
          .post('/api/settings')
          .send({ autoAckEnabled: 'false', autoAckRegex: '^(?!bot)test' })
          .expect(400);

        expect(res.body.error).toMatch(/lookaround|backreference/i);
      });

      it('accepts a valid regex when enabling auto-ack', async () => {
        const app = createApp(adminUser);

        await request(app)
          .post('/api/settings')
          .send({ autoAckEnabled: 'true', autoAckRegex: '^(test|ping)' })
          .expect(200);

        expect(databaseService.settings.setSettings).toHaveBeenCalled();
      });
    });

    it('should return 400 for out-of-range inactiveNodeThresholdHours', async () => {
      const app = createApp(adminUser);

      const res = await request(app)
        .post('/api/settings')
        .send({ inactiveNodeThresholdHours: '999' })
        .expect(400);

      expect(res.body.error).toContain('inactiveNodeThresholdHours');
    });

    it('should return 400 for zero inactiveNodeThresholdHours', async () => {
      const app = createApp(adminUser);

      const res = await request(app)
        .post('/api/settings')
        .send({ inactiveNodeThresholdHours: '0' })
        .expect(400);

      expect(res.body.error).toContain('inactiveNodeThresholdHours');
    });

    it('should return 400 for out-of-range inactiveNodeCheckIntervalMinutes', async () => {
      const app = createApp(adminUser);

      const res = await request(app)
        .post('/api/settings')
        .send({ inactiveNodeCheckIntervalMinutes: '2000' })
        .expect(400);

      expect(res.body.error).toContain('inactiveNodeCheckIntervalMinutes');
    });

    it('should filter out unknown settings keys', async () => {
      const app = createApp(adminUser);

      await request(app)
        .post('/api/settings')
        .send({ unknownSettingXYZ: 'value', meshName: 'Test' })
        .expect(200);

      // meshName is valid, unknownSettingXYZ should be filtered
      expect(databaseService.settings.setSettings).toHaveBeenCalled();
    });

    it('should return 500 when database fails', async () => {
      const app = createApp(adminUser);
      (databaseService as any).settings.setSettings.mockRejectedValue(new Error('DB error'));

      await request(app)
        .post('/api/settings')
        .send({ meshName: 'NewMesh' })
        .expect(500);
    });

    describe('appriseApiServerUrl (#3012)', () => {
      it('should accept a valid http URL', async () => {
        const app = createApp(adminUser);
        await request(app)
          .post('/api/settings')
          .send({ appriseApiServerUrl: 'http://apprise.example.com:8000' })
          .expect(200);
        expect(databaseService.settings.setSettings).toHaveBeenCalledWith(
          expect.objectContaining({ appriseApiServerUrl: 'http://apprise.example.com:8000' })
        );
      });

      it('should accept a valid https URL', async () => {
        const app = createApp(adminUser);
        await request(app)
          .post('/api/settings')
          .send({ appriseApiServerUrl: 'https://apprise.example.com' })
          .expect(200);
      });

      it('should accept an empty / whitespace value (clears the override)', async () => {
        const app = createApp(adminUser);
        await request(app)
          .post('/api/settings')
          .send({ appriseApiServerUrl: '   ' })
          .expect(200);
        expect(databaseService.settings.setSettings).toHaveBeenCalledWith(
          expect.objectContaining({ appriseApiServerUrl: '' })
        );
      });

      it('should reject a non-http(s) scheme', async () => {
        const app = createApp(adminUser);
        const res = await request(app)
          .post('/api/settings')
          .send({ appriseApiServerUrl: 'file:///etc/passwd' })
          .expect(400);
        expect(res.body.error).toContain('http://');
      });

      it('should reject garbage that is not a URL', async () => {
        const app = createApp(adminUser);
        const res = await request(app)
          .post('/api/settings')
          .send({ appriseApiServerUrl: 'not a url' })
          .expect(400);
        expect(res.body.error).toContain('valid http(s) URL');
      });
    });

    describe('translation endpoint URL validation', () => {
      it('should accept valid translation URLs and empty strings without mutating them', async () => {
        const app = createApp(adminUser);

        await request(app)
          .post('/api/settings')
          .send({
            translationUrl: 'http://custom-libre:5000',
            translationOpenAiBaseUrl: 'http://localhost:11434/v1',
            translationDeeplUrl: '',
          })
          .expect(200);

        expect(databaseService.settings.setSettings).toHaveBeenCalledWith(
          expect.objectContaining({
            translationUrl: 'http://custom-libre:5000',
            translationOpenAiBaseUrl: 'http://localhost:11434/v1',
            translationDeeplUrl: '',
          })
        );
      });

      it('should return 400 with INVALID_TRANSLATION_URL when translationUrl is malformed', async () => {
        const app = createApp(adminUser);

        const res = await request(app)
          .post('/api/settings')
          .send({ translationUrl: 'this isnt a valid url yo!' })
          .expect(400);

        expect(res.body).toMatchObject({
          success: false,
          code: 'INVALID_TRANSLATION_URL',
          error: 'translationUrl must be a valid http(s) URL',
        });
      });

      it('should return 400 with INVALID_TRANSLATION_URL when translationOpenAiBaseUrl has unsupported protocol', async () => {
        const app = createApp(adminUser);

        const res = await request(app)
          .post('/api/settings')
          .send({ translationOpenAiBaseUrl: 'ftp://invalid-protocol.com' })
          .expect(400);

        expect(res.body).toMatchObject({
          success: false,
          code: 'INVALID_TRANSLATION_URL',
          error: 'translationOpenAiBaseUrl must be a valid http(s) URL',
        });
      });

      it('should return 400 with INVALID_TRANSLATION_URL when translationDeeplUrl has file protocol', async () => {
        const app = createApp(adminUser);

        const res = await request(app)
          .post('/api/settings')
          .send({ translationDeeplUrl: 'file:///etc/passwd' })
          .expect(400);

        expect(res.body).toMatchObject({
          success: false,
          code: 'INVALID_TRANSLATION_URL',
          error: 'translationDeeplUrl must be a valid http(s) URL',
        });
      });
    });

    it('should return 403 when lacking settings:write permission', async () => {
        const app = createApp({ id: 2, username: 'user', isActive: true, isAdmin: false });
        (databaseService as any).findUserByIdAsync.mockResolvedValue({
          id: 2, username: 'user', isActive: true, isAdmin: false
        });
        (databaseService as any).checkPermissionAsync.mockResolvedValue(false);
        (databaseService as any).getUserPermissionSetAsync.mockResolvedValue({
          settings: { read: true, write: false },
          isAdmin: false,
        });

        await request(app)
          .post('/api/settings')
          .send({ appriseApiServerUrl: 'http://apprise.example.com:8000' })
          .expect(403);
      });
    });

  describe('POST /api/settings autoResponderTriggers (mailbox responseType)', () => {
    it('saves a mailbox trigger that has no response text', async () => {
      const app = createApp(adminUser);
      const triggers = [{
        id: 'mb1',
        trigger: 'betamsg {recipient} {body:.+},betainbox',
        responseType: 'mailbox',
        response: '',
        channels: ['dm'],
      }];

      await request(app)
        .post('/api/settings')
        .send({ autoResponderTriggers: JSON.stringify(triggers) })
        .expect(200);

      expect(databaseService.settings.setSettings).toHaveBeenCalled();
    });

    it('still requires response text for non-mailbox trigger types', async () => {
      const app = createApp(adminUser);
      const triggers = [{ id: 't1', trigger: 'hi', responseType: 'text', response: '' }];

      const res = await request(app)
        .post('/api/settings')
        .send({ autoResponderTriggers: JSON.stringify(triggers) })
        .expect(400);

      expect(res.body.error).toContain('response');
    });

    it('rejects an unknown responseType', async () => {
      const app = createApp(adminUser);
      const triggers = [{ id: 'x1', trigger: 'hi', responseType: 'bogus', response: 'x' }];

      const res = await request(app)
        .post('/api/settings')
        .send({ autoResponderTriggers: JSON.stringify(triggers) })
        .expect(400);

      expect(res.body.error).toContain('responseType');
    });
  });

  // Issue #3901: saving auto-delete-by-distance settings on a specific source's
  // panel (e.g. the MQTT broker) must restart THAT source's per-source scheduler
  // — not fall through to a global singleton. Regression: previously the
  // per-source save branch never restarted any distance scheduler at all.
  describe('POST /api/settings — noIndexEnabled robots gate (#4202)', () => {
    const setNoIndexSpy = vi.fn();

    beforeEach(() => {
      setSettingsCallbacks({ setNoIndexEnabled: setNoIndexSpy });
      setNoIndexSpy.mockClear();
    });

    afterAll(() => {
      setSettingsCallbacks({});
    });

    it('pushes true into the gate when enabled', async () => {
      const app = createApp(adminUser);

      const res = await request(app)
        .post('/api/settings')
        .send({ noIndexEnabled: '1' });

      expect(res.status).toBe(200);
      expect(setNoIndexSpy).toHaveBeenCalledWith(true);
    });

    it('pushes false into the gate when disabled', async () => {
      const app = createApp(adminUser);

      const res = await request(app)
        .post('/api/settings')
        .send({ noIndexEnabled: '0' });

      expect(res.status).toBe(200);
      expect(setNoIndexSpy).toHaveBeenCalledWith(false);
    });

    it('leaves the gate untouched when the payload has no noIndexEnabled key', async () => {
      const app = createApp(adminUser);

      const res = await request(app)
        .post('/api/settings')
        .send({ meshName: 'Somewhere' });

      expect(res.status).toBe(200);
      expect(setNoIndexSpy).not.toHaveBeenCalled();
    });
  });

  // Issue #3691 Phase 3: saving either cotFeed* key triggers the global CoT
  // feed restart callback (mirrors the noIndexEnabled gate spy test above —
  // this is also a global, not per-source, singleton).
  describe('POST /api/settings — restartCotFeed callback (#3691)', () => {
    const restartCotFeedSpy = vi.fn();

    beforeEach(() => {
      setSettingsCallbacks({ restartCotFeed: restartCotFeedSpy });
      restartCotFeedSpy.mockClear();
    });

    afterAll(() => {
      setSettingsCallbacks({});
    });

    it('restarts the CoT feed when cotFeedEnabled is saved', async () => {
      const app = createApp(adminUser);

      const res = await request(app)
        .post('/api/settings')
        .send({ cotFeedEnabled: '1' });

      expect(res.status).toBe(200);
      expect(restartCotFeedSpy).toHaveBeenCalledTimes(1);
    });

    it('restarts the CoT feed when cotFeedPort is saved', async () => {
      const app = createApp(adminUser);

      const res = await request(app)
        .post('/api/settings')
        .send({ cotFeedPort: '8089' });

      expect(res.status).toBe(200);
      expect(restartCotFeedSpy).toHaveBeenCalledTimes(1);
    });

    it('leaves the feed untouched when the payload has no cotFeed keys', async () => {
      const app = createApp(adminUser);

      const res = await request(app)
        .post('/api/settings')
        .send({ meshName: 'Somewhere' });

      expect(res.status).toBe(200);
      expect(restartCotFeedSpy).not.toHaveBeenCalled();
    });

    it('does not restart when saving cotFeed keys under a sourceId scope', async () => {
      const app = createApp(adminUser);

      const res = await request(app)
        .post('/api/settings?sourceId=mqtt-broker-1')
        .send({ cotFeedEnabled: '1' });

      expect(res.status).toBe(200);
      expect(restartCotFeedSpy).not.toHaveBeenCalled();
    });
  });

  // #4412 Phase 2: inactiveNodeNotificationService resolves threshold/interval/
  // cooldown per source on every tick, so a save only needs to invalidate the
  // affected source's (or every source's, for a global save) cached next-run
  // timestamp — restartInactiveNodeService/stopInactiveNodeService are gone.
  describe('POST /api/settings — rescheduleInactiveNodeService callback (#4412 Phase 2)', () => {
    const rescheduleSpy = vi.fn();

    beforeEach(() => {
      setSettingsCallbacks({ rescheduleInactiveNodeService: rescheduleSpy });
      rescheduleSpy.mockClear();
    });

    afterAll(() => {
      setSettingsCallbacks({});
    });

    it('global save of an inactive-node key reschedules every source (null)', async () => {
      const app = createApp(adminUser);

      const res = await request(app)
        .post('/api/settings')
        .send({ inactiveNodeThresholdHours: '48' });

      expect(res.status).toBe(200);
      expect(rescheduleSpy).toHaveBeenCalledTimes(1);
      expect(rescheduleSpy).toHaveBeenCalledWith(null);
    });

    it('global save with no inactive-node key does not reschedule', async () => {
      const app = createApp(adminUser);

      const res = await request(app)
        .post('/api/settings')
        .send({ meshName: 'Somewhere' });

      expect(res.status).toBe(200);
      expect(rescheduleSpy).not.toHaveBeenCalled();
    });

    it('scoped save of an inactive-node key reschedules only that source', async () => {
      const app = createApp(adminUser);

      const res = await request(app)
        .post('/api/settings?sourceId=mqtt-broker-1')
        .send({ inactiveNodeCheckIntervalMinutes: '30' });

      expect(res.status).toBe(200);
      expect(rescheduleSpy).toHaveBeenCalledTimes(1);
      expect(rescheduleSpy).toHaveBeenCalledWith('mqtt-broker-1');
    });

    it('scoped save with no inactive-node key does not reschedule', async () => {
      const app = createApp(adminUser);

      const res = await request(app)
        .post('/api/settings?sourceId=mqtt-broker-1')
        .send({ hideIncompleteNodes: '1' });

      expect(res.status).toBe(200);
      expect(rescheduleSpy).not.toHaveBeenCalled();
    });
  });

  describe('POST /api/settings — per-source auto-delete-by-distance (#3901)', () => {
    const restartSpy = vi.fn();
    const stopSpy = vi.fn();

    beforeEach(() => {
      setSettingsCallbacks({
        restartAutoDeleteByDistanceService: restartSpy,
        stopAutoDeleteByDistanceService: stopSpy,
      });
      restartSpy.mockClear();
      stopSpy.mockClear();
    });

    afterAll(() => {
      setSettingsCallbacks({});
    });

    it('restarts the per-source scheduler with the sourceId when enabled distance settings are saved', async () => {
      (databaseService as any).settings.getSettingForSource.mockResolvedValue('true');
      const app = createApp(adminUser);

      const res = await request(app)
        .post('/api/settings?sourceId=mqtt-broker-1')
        .send({ autoDeleteByDistanceEnabled: 'true', autoDeleteByDistanceThresholdKm: '50' });

      expect(res.status).toBe(200);
      // Stored under the source prefix, and the source's own scheduler restarted.
      expect((databaseService as any).settings.setSourceSettings).toHaveBeenCalledWith(
        'mqtt-broker-1',
        expect.objectContaining({ autoDeleteByDistanceEnabled: 'true' }),
      );
      expect(restartSpy).toHaveBeenCalledWith('mqtt-broker-1');
      expect(stopSpy).not.toHaveBeenCalled();
    });

    it('a save that turns it on restarts like any other save, with no start option (#6365)', async () => {
      // Off before the write; the mocked write stores the new flag.
      let stored: string | null = 'false';
      const mockDb = databaseService as any;
      mockDb.settings.getSettingForSource.mockImplementation(async (_id: string, key: string) =>
        key === 'autoDeleteByDistanceEnabled' ? stored : null);
      mockDb.settings.setSourceSettings.mockImplementation(async (_id: string, values: Record<string, string>) => {
        if ('autoDeleteByDistanceEnabled' in values) stored = values.autoDeleteByDistanceEnabled;
      });
      const app = createApp(adminUser);

      const res = await request(app)
        .post('/api/settings?sourceId=mqtt-broker-1')
        .send({ autoDeleteByDistanceEnabled: 'true' });

      expect(res.status).toBe(200);
      // Saving does not start a run: the scheduler re-arms from the persisted
      // last run, exactly as for a save that keeps it on.
      expect(restartSpy).toHaveBeenCalledTimes(1);
      expect(restartSpy).toHaveBeenCalledWith('mqtt-broker-1');
    });

    it('stops the per-source scheduler when distance settings are saved with the feature disabled', async () => {
      (databaseService as any).settings.getSettingForSource.mockResolvedValue('false');
      const app = createApp(adminUser);

      const res = await request(app)
        .post('/api/settings?sourceId=mqtt-broker-1')
        .send({ autoDeleteByDistanceEnabled: 'false' });

      expect(res.status).toBe(200);
      expect(stopSpy).toHaveBeenCalledWith('mqtt-broker-1');
      expect(restartSpy).not.toHaveBeenCalled();
    });

    it('leaves the scheduler untouched when the payload has no distance keys', async () => {
      const app = createApp(adminUser);

      const res = await request(app)
        .post('/api/settings?sourceId=mqtt-broker-1')
        .send({ meshName: 'Somewhere' });

      expect(res.status).toBe(200);
      expect(restartSpy).not.toHaveBeenCalled();
      expect(stopSpy).not.toHaveBeenCalled();
    });
  });

  describe('POST /api/settings/test-apprise (#3012)', () => {
    const fetchMock = vi.fn();
    const originalFetch = globalThis.fetch;

    beforeEach(() => {
      fetchMock.mockReset();
      globalThis.fetch = fetchMock as any;
    });

    afterAll(() => {
      globalThis.fetch = originalFetch;
    });

    it('returns ok:true when the Apprise server responds 200', async () => {
      fetchMock.mockResolvedValue(new Response(JSON.stringify({ status: 'ok' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }));

      const app = createApp(adminUser);
      const res = await request(app)
        .post('/api/settings/test-apprise')
        .send({ url: 'http://apprise.example.com:8000' })
        .expect(200);

      expect(res.body.ok).toBe(true);
      expect(res.body.status).toBe(200);
      expect(typeof res.body.latencyMs).toBe('number');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0][0]).toBe('http://apprise.example.com:8000/health');
    });

    it('strips trailing slashes from the supplied URL before probing', async () => {
      fetchMock.mockResolvedValue(new Response('{}', { status: 200 }));

      const app = createApp(adminUser);
      await request(app)
        .post('/api/settings/test-apprise')
        .send({ url: 'http://apprise.example.com:8000///' })
        .expect(200);

      expect(fetchMock.mock.calls[0][0]).toBe('http://apprise.example.com:8000/health');
    });

    it('returns ok:false with status when the Apprise server returns a non-2xx', async () => {
      fetchMock.mockResolvedValue(new Response('boom', { status: 503 }));

      const app = createApp(adminUser);
      const res = await request(app)
        .post('/api/settings/test-apprise')
        .send({ url: 'http://apprise.example.com:8000' })
        .expect(200);

      expect(res.body.ok).toBe(false);
      expect(res.body.status).toBe(503);
      expect(res.body.error).toContain('503');
    });

    it('returns ok:false when fetch throws (network failure)', async () => {
      fetchMock.mockRejectedValue(new Error('ECONNREFUSED'));

      const app = createApp(adminUser);
      const res = await request(app)
        .post('/api/settings/test-apprise')
        .send({ url: 'http://apprise.example.com:8000' })
        .expect(200);

      expect(res.body.ok).toBe(false);
      expect(res.body.error).toContain('ECONNREFUSED');
    });

    it('falls back to the saved global setting when no URL is supplied', async () => {
      fetchMock.mockResolvedValue(new Response('{}', { status: 200 }));
      (databaseService as any).settings.getSetting.mockResolvedValue('http://saved.example.com:8000');

      const app = createApp(adminUser);
      const res = await request(app)
        .post('/api/settings/test-apprise')
        .send({})
        .expect(200);

      expect(res.body.ok).toBe(true);
      expect(fetchMock.mock.calls[0][0]).toBe('http://saved.example.com:8000/health');
    });

    it('falls back to http://localhost:8000 when no URL and no saved setting', async () => {
      fetchMock.mockResolvedValue(new Response('{}', { status: 200 }));
      (databaseService as any).settings.getSetting.mockResolvedValue(null);

      const app = createApp(adminUser);
      await request(app)
        .post('/api/settings/test-apprise')
        .send({})
        .expect(200);

      expect(fetchMock.mock.calls[0][0]).toBe('http://localhost:8000/health');
    });

    it('rejects a non-http(s) scheme with 400', async () => {
      const app = createApp(adminUser);
      const res = await request(app)
        .post('/api/settings/test-apprise')
        .send({ url: 'file:///etc/passwd' })
        .expect(400);

      expect(res.body.ok).toBe(false);
      expect(res.body.error).toContain('http://');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('rejects garbage that is not a URL with 400', async () => {
      const app = createApp(adminUser);
      const res = await request(app)
        .post('/api/settings/test-apprise')
        .send({ url: 'not a url' })
        .expect(400);

      expect(res.body.ok).toBe(false);
      expect(res.body.error).toContain('Invalid URL');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    // SSRF-04 (issue #6079): the old hand-rolled denylist only matched the
    // dotted-decimal 169.254/16 form and two metadata hostnames, so the
    // IPv4-mapped IPv6 metadata form slipped through to fetch().
    it('rejects the IPv4-mapped IPv6 metadata address with 400 (no fetch)', async () => {
      const app = createApp(adminUser);
      const res = await request(app)
        .post('/api/settings/test-apprise')
        .send({ url: 'http://[::ffff:a9fe:a9fe]:8000' })
        .expect(400);

      expect(res.body.ok).toBe(false);
      expect(res.body.error).toMatch(/not permitted/i);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('rejects a dotted-decimal cloud-metadata URL with 400 (no fetch)', async () => {
      const app = createApp(adminUser);
      const res = await request(app)
        .post('/api/settings/test-apprise')
        .send({ url: 'http://169.254.169.254/latest/meta-data/' })
        .expect(400);

      expect(res.body.ok).toBe(false);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('returns 403 when lacking settings:write permission', async () => {
      const app = createApp({ id: 2, username: 'user', isActive: true, isAdmin: false });
      (databaseService as any).findUserByIdAsync.mockResolvedValue({
        id: 2, username: 'user', isActive: true, isAdmin: false,
      });
      (databaseService as any).checkPermissionAsync.mockResolvedValue(false);
      (databaseService as any).getUserPermissionSetAsync.mockResolvedValue({
        settings: { read: true, write: false },
        isAdmin: false,
      });

      await request(app)
        .post('/api/settings/test-apprise')
        .send({ url: 'http://apprise.example.com:8000' })
        .expect(403);

      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  // WP2 (#4412 Phase 1) — route hardening: deny-list key filter, permission
  // scoping, audit restructure, maxNodeAgeHours validation, and the
  // localStatsIntervalMinutes per-source handler. Test rows a–g from
  // PER_SOURCE_NODE_DISPLAY_PHASE1_SPEC.md §6.2.
  describe('POST /api/settings — WP2 per-source route hardening (#4412 §6.2 a-g)', () => {
    // (a) maxNodeAgeHours range validation (§3.5)
    describe('(a) maxNodeAgeHours range validation', () => {
      // #4947: 0 is now valid ("never / show all"); negatives still rejected.
      it.each([-1, 721, 'abc', ''])('rejects %s with 400 INVALID_MAX_NODE_AGE_HOURS', async (value) => {
        const app = createApp(adminUser);
        const res = await request(app)
          .post('/api/settings')
          .send({ maxNodeAgeHours: value as any })
          .expect(400);

        expect(res.body.code).toBe('INVALID_MAX_NODE_AGE_HOURS');
        expect(databaseService.settings.setSettings).not.toHaveBeenCalled();
      });

      it.each([0, 1, 24, 168, 720])('accepts %s with 200', async (value) => {
        const app = createApp(adminUser);
        await request(app)
          .post('/api/settings')
          .send({ maxNodeAgeHours: String(value) })
          .expect(200);
      });
    });

    // (a1) #5376: TX-target window used when maxNodeAgeHours is 0. It bounds
    // which nodes MeshMonitor transmits to, so 0 ("no bound") is rejected.
    describe('(a1) txTargetMaxAgeHoursWhenUnlimited range validation (#5376)', () => {
      it.each([0, -1, 721, 1.5, 'abc', ''])('rejects %s with 400 INVALID_TX_TARGET_MAX_AGE_HOURS', async (value) => {
        const app = createApp(adminUser);
        const res = await request(app)
          .post('/api/settings')
          .send({ txTargetMaxAgeHoursWhenUnlimited: value as any })
          .expect(400);

        expect(res.body.code).toBe('INVALID_TX_TARGET_MAX_AGE_HOURS');
        expect(databaseService.settings.setSettings).not.toHaveBeenCalled();
      });

      it.each([1, 24, 168, 720])('accepts %s with 200', async (value) => {
        const app = createApp(adminUser);
        await request(app)
          .post('/api/settings')
          .send({ txTargetMaxAgeHoursWhenUnlimited: String(value) })
          .expect(200);
      });
    });

    // (a2) automationAirtimeCutoffNeighborMaxHops range validation (#4801):
    // 0-7 inclusive is accepted; anything else 400s and the setter callback
    // must not run.
    describe('(a2) automationAirtimeCutoffNeighborMaxHops range validation (#4801)', () => {
      it.each([-1, 8, 'abc'])('rejects %s with 400', async (value) => {
        const app = createApp(adminUser);
        const res = await request(app)
          .post('/api/settings')
          .send({ automationAirtimeCutoffNeighborMaxHops: value as any })
          .expect(400);

        expect(res.body.error).toMatch(/automationAirtimeCutoffNeighborMaxHops/);
        expect(databaseService.settings.setSettings).not.toHaveBeenCalled();
      });

      it.each([0, 1, 2, 7])('accepts %s with 200', async (value) => {
        const app = createApp(adminUser);
        await request(app)
          .post('/api/settings')
          .send({ automationAirtimeCutoffNeighborMaxHops: String(value) })
          .expect(200);
      });
    });

    // (a3) issue #6007: neighbour selection mode, sample count (3-5, clamped)
    // and the manual pick list (3-5 unique node numbers).
    describe('(a3) airtime cutoff neighbour selection (#6007)', () => {
      const selectionSpy = vi.fn();
      beforeEach(() => {
        selectionSpy.mockClear();
        setSettingsCallbacks({ setAutomationAirtimeCutoffNeighborSelection: selectionSpy });
      });
      afterAll(() => setSettingsCallbacks({}));

      it('rejects an unknown mode', async () => {
        const res = await request(createApp(adminUser))
          .post('/api/settings').send({ automationAirtimeCutoffNeighborMode: 'random' }).expect(400);
        expect(res.body.code).toBe('INVALID_AIRTIME_NEIGHBOR_MODE');
        expect(databaseService.settings.setSettings).not.toHaveBeenCalled();
      });

      it('rejects a non-numeric sample count', async () => {
        const res = await request(createApp(adminUser))
          .post('/api/settings').send({ automationAirtimeCutoffNeighborSampleCount: 'abc' }).expect(400);
        expect(res.body.code).toBe('INVALID_AIRTIME_SAMPLE_COUNT');
      });

      it.each([['1', '3'], ['4', '4'], ['9', '5']])('clamps sample count %s to %s before saving', async (sent, stored) => {
        await request(createApp(adminUser))
          .post('/api/settings?sourceId=mqtt-broker-1')
          .send({ automationAirtimeCutoffNeighborSampleCount: sent })
          .expect(200);
        expect(databaseService.settings.setSourceSettings).toHaveBeenCalledWith(
          'mqtt-broker-1',
          expect.objectContaining({ automationAirtimeCutoffNeighborSampleCount: stored }),
        );
        expect(selectionSpy).toHaveBeenCalledWith(expect.objectContaining({ sampleCount: stored }), 'mqtt-broker-1');
      });

      it.each([
        ['two nodes', '[1,2]'],
        ['six nodes', '[1,2,3,4,5,6]'],
        ['duplicates', '[1,1,2]'],
        ['not an array', '{"a":1}'],
        ['bad JSON', '[1,'],
        ['bad entries', '[1,2,"x"]'],
      ])('rejects a manual list with %s', async (_label, nodes) => {
        const res = await request(createApp(adminUser))
          .post('/api/settings').send({ automationAirtimeCutoffNeighborNodes: nodes }).expect(400);
        expect(res.body.code).toBe('INVALID_AIRTIME_NEIGHBOR_NODES');
        expect(selectionSpy).not.toHaveBeenCalled();
      });

      it('rejects manual mode without 3-5 picks in the same save', async () => {
        const res = await request(createApp(adminUser))
          .post('/api/settings').send({ automationAirtimeCutoffNeighborMode: 'manual' }).expect(400);
        expect(res.body.code).toBe('INVALID_AIRTIME_NEIGHBOR_NODES');
      });

      it('accepts manual mode with 3-5 picks and an empty list in auto mode', async () => {
        await request(createApp(adminUser))
          .post('/api/settings?sourceId=mqtt-broker-1')
          .send({ automationAirtimeCutoffNeighborMode: 'manual', automationAirtimeCutoffNeighborNodes: '[10, 20, 30, 40, 50]' })
          .expect(200);
        expect(selectionSpy).toHaveBeenCalledWith(
          { mode: 'manual', sampleCount: undefined, nodes: '[10,20,30,40,50]' },
          'mqtt-broker-1',
        );
        await request(createApp(adminUser))
          .post('/api/settings')
          .send({ automationAirtimeCutoffNeighborMode: 'auto', automationAirtimeCutoffNeighborNodes: '[]' })
          .expect(200);
        expect(selectionSpy).toHaveBeenLastCalledWith({ mode: 'auto', sampleCount: undefined, nodes: '[]' }, null);
      });
    });

    // (b) a global-only key is dropped (never 400) under ?sourceId= and
    // reported in ignoredKeys (§2.3).
    it('(b) drops a global-only key under ?sourceId= and reports it in ignoredKeys', async () => {
      const app = createApp(adminUser);
      const res = await request(app)
        .post('/api/settings?sourceId=mqtt-broker-1')
        .send({ cotFeedEnabled: '1' })
        .expect(200);

      expect(databaseService.settings.setSourceSettings).toHaveBeenCalledTimes(1);
      const [calledSourceId, calledSettings] = (databaseService.settings.setSourceSettings as any).mock.calls[0];
      expect(calledSourceId).toBe('mqtt-broker-1');
      expect(calledSettings).not.toHaveProperty('cotFeedEnabled');
      expect(res.body.data.ignoredKeys).toContain('cotFeedEnabled');
    });

    // (b2) same GLOBAL_ONLY drop, for the Coverage Report retention setting
    // (#5277 P1 WP2) — a source-scoped POST must never persist it per-source,
    // per the §5080 bare-key trap the deny-list exists to prevent.
    it('(b2) drops coverage_retention_days under ?sourceId= and reports it in ignoredKeys', async () => {
      const app = createApp(adminUser);
      const res = await request(app)
        .post('/api/settings?sourceId=mqtt-broker-1')
        .send({ coverage_retention_days: '30' })
        .expect(200);

      expect(databaseService.settings.setSourceSettings).toHaveBeenCalledTimes(1);
      const [calledSourceId, calledSettings] = (databaseService.settings.setSourceSettings as any).mock.calls[0];
      expect(calledSourceId).toBe('mqtt-broker-1');
      expect(calledSettings).not.toHaveProperty('coverage_retention_days');
      expect(res.body.data.ignoredKeys).toContain('coverage_retention_days');
    });

    // (c) the per-source branch now audits (§3.4) — it used to return before
    // reaching the audit block at all.
    it('(c) audits a per-source write with sourceId inside details', async () => {
      const app = createApp(adminUser);
      await request(app)
        .post('/api/settings?sourceId=mqtt-broker-1')
        .send({ hideIncompleteNodes: '1' })
        .expect(200);

      expect(databaseService.auditLogAsync).toHaveBeenCalledTimes(1);
      const call = (databaseService.auditLogAsync as any).mock.calls[0];
      expect(call[1]).toBe('settings_updated');
      expect(call[2]).toBe('settings');
      const details = JSON.parse(call[3]);
      expect(details.sourceId).toBe('mqtt-broker-1');
      expect(details.keys).toContain('hideIncompleteNodes');
    });

    // (d) regression pin for the §2.1 audit — every one of the ten keys that
    // are legitimately source-scoped but never read by server code must still
    // reach setSourceSettings, with an empty ignoredKeys.
    it('(d) all ten §2.1 client-only per-source keys reach setSourceSettings with empty ignoredKeys', async () => {
      const app = createApp(adminUser);
      const body: Record<string, string> = {
        telemetryFavorites: '["a"]',
        telemetryCustomOrder: '["b"]',
        dashboardWidgets: '[]',
        dashboardSolarVisibility: '1',
        autoKeyManagementIntervalMinutes: '5',
        autoKeyManagementMaxExchanges: '3',
        autoKeyManagementAutoPurge: 'true',
        autoKeyManagementImmediatePurge: 'false',
        remoteAdminScannerExpirationHours: '24',
        autoAckTestMessages: 'hi',
      };

      const res = await request(app)
        .post('/api/settings?sourceId=mqtt-broker-1')
        .send(body)
        .expect(200);

      const [, calledSettings] = (databaseService.settings.setSourceSettings as any).mock.calls[0];
      for (const [key, value] of Object.entries(body)) {
        expect(calledSettings[key]).toBe(value);
      }
      expect(res.body.data.ignoredKeys).toEqual([]);
    });

    // (e) the polarity pin: a valid key in NEITHER PER_SOURCE_SETTINGS_KEYS nor
    // GLOBAL_ONLY_SETTINGS_KEYS must still be written per-source. Fails if
    // anyone re-inverts the filter into an allow-list (§2.2). (Was temperatureUnit
    // until #5558 made the UI preferences global-only.)
    it('(e) a valid key in neither constant list is still written per-source (default-allow polarity pin)', async () => {
      const app = createApp(adminUser);
      const res = await request(app)
        .post('/api/settings?sourceId=mqtt-broker-1')
        .send({ telemetryVisualizationHours: '48' })
        .expect(200);

      const [, calledSettings] = (databaseService.settings.setSourceSettings as any).mock.calls[0];
      expect(calledSettings.telemetryVisualizationHours).toBe('48');
      expect(res.body.data.ignoredKeys).toEqual([]);
    });

    // (f) the global (unscoped) POST path is byte-identical to before WP2.
    it('(f) global POST response shape and setSettings payload are unchanged', async () => {
      const app = createApp(adminUser);
      const res = await request(app)
        .post('/api/settings')
        .send({ hideIncompleteNodes: '1' })
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.settings).toEqual(expect.objectContaining({ hideIncompleteNodes: '1' }));
      expect(res.body.data).toBeUndefined();
      expect(res.body.ignoredKeys).toBeUndefined();
      expect(databaseService.settings.setSettings).toHaveBeenCalledWith(
        expect.objectContaining({ hideIncompleteNodes: '1' })
      );
    });

    // (g) §3.5b: localStatsIntervalMinutes now has a per-source handler; the
    // global handler's behavior (resolves the primary manager) is untouched.
    describe('(g) setLocalStatsInterval sourceId plumbing (§3.5b)', () => {
      const setLocalStatsSpy = vi.fn();

      beforeEach(() => {
        setSettingsCallbacks({ setLocalStatsInterval: setLocalStatsSpy });
        setLocalStatsSpy.mockClear();
      });

      afterAll(() => {
        setSettingsCallbacks({});
      });

      it('global save resolves the primary manager exactly as before (no sourceId arg)', async () => {
        const app = createApp(adminUser);
        await request(app)
          .post('/api/settings')
          .send({ localStatsIntervalMinutes: '20' })
          .expect(200);

        expect(setLocalStatsSpy).toHaveBeenCalledTimes(1);
        expect(setLocalStatsSpy.mock.calls[0]).toEqual([20]);
      });

      it('scoped save passes the sourceId through to the callback', async () => {
        const app = createApp(adminUser);
        await request(app)
          .post('/api/settings?sourceId=mqtt-broker-1')
          .send({ localStatsIntervalMinutes: '20' })
          .expect(200);

        expect(setLocalStatsSpy).toHaveBeenCalledTimes(1);
        expect(setLocalStatsSpy.mock.calls[0]).toEqual([20, 'mqtt-broker-1']);
      });
    });

    // AC7: the per-source branch must not fire global-only side-effect callbacks.
    // inactiveNodeThresholdHours is EXCLUDED from that claim as of #4412 Phase 2:
    // the service now resolves its config per source, so a scoped save legitimately
    // fires rescheduleInactiveNodeService(sourceId) — scoped, not global.
    // Auto Key Management is likewise per-source since #6365: a scoped save
    // re-applies it for that source only (never the global null fan-out).
    it('per-source write fires no global-only side-effect callback', async () => {
      const restartCotFeedSpy = vi.fn();
      const rescheduleInactiveNodeSpy = vi.fn();
      const applyKeyRepairSpy = vi.fn();
      setSettingsCallbacks({
        restartCotFeed: restartCotFeedSpy,
        rescheduleInactiveNodeService: rescheduleInactiveNodeSpy,
        applyKeyRepairSettings: applyKeyRepairSpy,
      });

      const app = createApp(adminUser);
      await request(app)
        .post('/api/settings?sourceId=mqtt-broker-1')
        .send({
          hideIncompleteNodes: '1',
          inactiveNodeThresholdHours: '48',
          autoKeyManagementEnabled: 'true',
        })
        .expect(200);

      expect(restartCotFeedSpy).not.toHaveBeenCalled();
      expect(applyKeyRepairSpy).toHaveBeenCalledTimes(1);
      expect(applyKeyRepairSpy).toHaveBeenCalledWith('mqtt-broker-1');
      expect(rescheduleInactiveNodeSpy).toHaveBeenCalledTimes(1);
      expect(rescheduleInactiveNodeSpy).toHaveBeenCalledWith('mqtt-broker-1');

      setSettingsCallbacks({});
    });
  });

  describe('DELETE /api/settings', () => {
    it('should reset settings to defaults', async () => {
      const app = createApp(adminUser);

      const res = await request(app)
        .delete('/api/settings')
        .expect(200);

      expect(databaseService.settings.deleteAllSettings).toHaveBeenCalled();
    });

    it('should return 401 when not authenticated', async () => {
      const app = createApp(null);
      (databaseService as any).findUserByIdAsync.mockResolvedValue(null);

      await request(app)
        .delete('/api/settings')
        .expect(401);
    });

    it('should return 403 when lacking settings:write permission', async () => {
      const app = createApp({ id: 2, username: 'user', isActive: true, isAdmin: false });
      (databaseService as any).findUserByIdAsync.mockResolvedValue({
        id: 2, username: 'user', isActive: true, isAdmin: false
      });
      (databaseService as any).checkPermissionAsync.mockResolvedValue(false);
      (databaseService as any).getUserPermissionSetAsync.mockResolvedValue({
        settings: { read: true, write: false },
        isAdmin: false,
      });

      await request(app)
        .delete('/api/settings')
        .expect(403);
    });

    it('should return 500 when database fails', async () => {
      const app = createApp(adminUser);
      (databaseService as any).settings.deleteAllSettings.mockRejectedValue(new Error('DB error'));

      await request(app)
        .delete('/api/settings')
        .expect(500);
    });
  });
});

describe('validateTileUrl', () => {
  it('should accept valid tile URL with z, x, y placeholders', () => {
    expect(validateTileUrl('https://tile.openstreetmap.org/{z}/{x}/{y}.png')).toBe(true);
  });

  it('should accept valid tile URL with subdomains', () => {
    expect(validateTileUrl('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png')).toBe(true);
  });

  it('should reject URL missing z placeholder', () => {
    expect(validateTileUrl('https://tile.example.com/{x}/{y}.png')).toBe(false);
  });

  it('should reject URL missing x placeholder', () => {
    expect(validateTileUrl('https://tile.example.com/{z}/{y}.png')).toBe(false);
  });

  it('should reject URL missing y placeholder', () => {
    expect(validateTileUrl('https://tile.example.com/{z}/{x}.png')).toBe(false);
  });

  it('should reject non-http/https protocol', () => {
    expect(validateTileUrl('ftp://tile.example.com/{z}/{x}/{y}.png')).toBe(false);
  });

  it('should reject invalid URL', () => {
    expect(validateTileUrl('not-a-url/{z}/{x}/{y}')).toBe(false);
  });
});

describe('validateCustomTilesets', () => {
  const validTileset = {
    id: 'custom-test123',
    name: 'Test Tileset',
    url: 'https://tile.example.com/{z}/{x}/{y}.png',
    attribution: 'Test Attribution',
    maxZoom: 18,
    description: 'A test tileset',
    createdAt: 1000000,
    updatedAt: 1000000,
  };

  it('should accept valid tilesets array', () => {
    expect(validateCustomTilesets([validTileset])).toBe(true);
  });

  it('should accept empty array', () => {
    expect(validateCustomTilesets([])).toBe(true);
  });

  it('should reject non-array input', () => {
    expect(validateCustomTilesets('not-array' as any)).toBe(false);
  });

  it('should reject tileset with id not starting with "custom-"', () => {
    expect(validateCustomTilesets([{ ...validTileset, id: 'osm' }])).toBe(false);
  });

  it('should reject tileset with maxZoom > 22', () => {
    expect(validateCustomTilesets([{ ...validTileset, maxZoom: 23 }])).toBe(false);
  });

  it('should reject tileset with maxZoom < 1', () => {
    expect(validateCustomTilesets([{ ...validTileset, maxZoom: 0 }])).toBe(false);
  });

  it('should reject tileset with name too long (> 100 chars)', () => {
    expect(validateCustomTilesets([{ ...validTileset, name: 'a'.repeat(101) }])).toBe(false);
  });

  it('should reject tileset with invalid URL', () => {
    expect(validateCustomTilesets([{ ...validTileset, url: 'invalid-url' }])).toBe(false);
  });

  it('should reject tileset missing required fields', () => {
    const { name, ...incomplete } = validTileset;
    expect(validateCustomTilesets([incomplete as any])).toBe(false);
  });
});

describe('validateAppriseProbeUrl', () => {
  it('accepts a bare http URL and builds /health', () => {
    const r = validateAppriseProbeUrl('http://localhost:8000');
    expect(r.ok).toBe(true);
    expect(r.probeUrl).toBe('http://localhost:8000/health');
  });

  it('accepts an https URL with a path prefix and preserves it', () => {
    const r = validateAppriseProbeUrl('https://apprise.example.com/api');
    expect(r.ok).toBe(true);
    expect(r.probeUrl).toBe('https://apprise.example.com/api/health');
  });

  it('strips multiple trailing slashes without regex backtracking', () => {
    const r = validateAppriseProbeUrl('http://localhost:8000/apprise-api/////');
    expect(r.ok).toBe(true);
    expect(r.probeUrl).toBe('http://localhost:8000/apprise-api/health');
  });

  it('accepts RFC1918 hosts (Docker compose / LAN deployments)', () => {
    const r = validateAppriseProbeUrl('http://192.168.1.50:8000');
    expect(r.ok).toBe(true);
    expect(r.probeUrl).toBe('http://192.168.1.50:8000/health');
  });

  it('rejects empty input', () => {
    expect(validateAppriseProbeUrl('')).toEqual({ ok: false, error: 'URL is required' });
  });

  it('rejects inputs longer than the cap', () => {
    const oversized = 'http://example.com/' + 'a'.repeat(MAX_APPRISE_PROBE_URL_LENGTH);
    const r = validateAppriseProbeUrl(oversized);
    expect(r.ok).toBe(false);
    expect(r.error).toBe('URL is too long');
  });

  it('rejects non-http(s) protocols', () => {
    expect(validateAppriseProbeUrl('file:///etc/passwd').ok).toBe(false);
    expect(validateAppriseProbeUrl('ftp://example.com').ok).toBe(false);
    expect(validateAppriseProbeUrl('javascript:alert(1)').ok).toBe(false);
  });

  it('rejects unparsable input', () => {
    expect(validateAppriseProbeUrl('not a url').ok).toBe(false);
    expect(validateAppriseProbeUrl('http://').ok).toBe(false);
  });

  it('blocks AWS/Azure IPv4 IMDS (169.254.169.254)', () => {
    const r = validateAppriseProbeUrl('http://169.254.169.254/latest/meta-data/');
    expect(r.ok).toBe(false);
    expect(r.error).toBe('Host is not permitted');
  });

  it('blocks the rest of the 169.254.0.0/16 link-local range', () => {
    expect(validateAppriseProbeUrl('http://169.254.0.1').ok).toBe(false);
    expect(validateAppriseProbeUrl('http://169.254.255.254').ok).toBe(false);
  });

  it('blocks GCP IMDS hostname (case-insensitive)', () => {
    expect(validateAppriseProbeUrl('http://metadata.google.internal/').ok).toBe(false);
    expect(validateAppriseProbeUrl('http://Metadata.Google.Internal/').ok).toBe(false);
  });

  it('blocks Azure IMDS hostname', () => {
    expect(validateAppriseProbeUrl('http://metadata.azure.com/').ok).toBe(false);
  });

  it('does not over-block similar-looking hosts', () => {
    expect(validateAppriseProbeUrl('http://metadata.google.internal.evil.com/').ok).toBe(true);
    expect(validateAppriseProbeUrl('http://169.254.169.254.nip.io/').ok).toBe(true);
    expect(validateAppriseProbeUrl('http://169.253.169.254/').ok).toBe(true);
  });
});
