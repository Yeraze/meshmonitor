import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import express from 'express';

const mockPush = vi.hoisted(() => ({
  getPublicKeyAsync: vi.fn(),
  getVapidStatusAsync: vi.fn(),
  updateVapidSubject: vi.fn(),
  saveSubscription: vi.fn(),
  removeSubscription: vi.fn(),
  sendToUser: vi.fn(),
  isAvailable: vi.fn(),
}));

const mockApprise = vi.hoisted(() => ({
  isAvailable: vi.fn(),
  sendNotificationToUrls: vi.fn(),
  configureUrls: vi.fn(),
}));

const mockNotif = vi.hoisted(() => ({
  getUserNotificationPreferencesAsync: vi.fn(),
  resolveNotificationPreferencesAsync: vi.fn(),
  saveUserNotificationPreferencesAsync: vi.fn(),
  applyNodeNamePrefixAsync: vi.fn(),
}));

const mockManager = vi.hoisted(() => ({
  getLocalNodeInfo: vi.fn(),
}));

vi.mock('../services/pushNotificationService.js', () => ({
  pushNotificationService: mockPush,
}));

// Keep the real `resolveAppriseServerUrl`/`appriseNotifyEndpoint` exports (pure
// functions, no I/O) so this suite exercises the actual resolver rather than a
// re-implementation of it — only the stateful `appriseNotificationService`
// singleton is replaced with a mock. Its own dependencies (database.js,
// meshtasticManager.js, sourceManagerRegistry.js, sourceManagerTypes.js) are
// already mocked below by absolute path, so loading the real module here is safe.
vi.mock('../services/appriseNotificationService.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/appriseNotificationService.js')>();
  return {
    ...actual,
    appriseNotificationService: mockApprise,
  };
});

vi.mock('../utils/notificationFiltering.js', () => mockNotif);

vi.mock('../meshtasticManager.js', () => ({
  fallbackManager: mockManager,
}));

// No primary meshtastic_tcp source registered — falls through to
// fallbackManager above (#3962 Phase 4.2a WP4).
vi.mock('../sourceManagerRegistry.js', () => ({
  sourceManagerRegistry: {},
}));

vi.mock('../sourceManagerTypes.js', () => ({
  getPrimaryMeshtasticManager: () => undefined,
}));

vi.mock('../../services/database.js', () => ({
  default: {
    settings: {
      getSetting: vi.fn(),
      setSetting: vi.fn(),
    },
    sources: {
      getSource: vi.fn(),
    },
    notifications: {
      getUserPreferences: vi.fn(),
      getMeshPreferences: vi.fn(async () => null),
      setPushSourceIds: vi.fn(async () => undefined),
    },
  },
}));

// Auth middleware mocks: inject a session/user so handlers proceed.
vi.mock('../auth/authMiddleware.js', () => ({
  optionalAuth: () => (req: any, _res: any, next: any) => {
    req.session = req.session || { userId: 1 };
    next();
  },
  requireAuth: () => (req: any, _res: any, next: any) => {
    req.session = req.session || { userId: 1 };
    next();
  },
  requireAdmin: () => (req: any, _res: any, next: any) => {
    req.session = req.session || { userId: 1 };
    req.user = { id: 1, isAdmin: true };
    next();
  },
  requirePermission: () => (req: any, _res: any, next: any) => {
    req.session = req.session || { userId: 1 };
    next();
  },
}));

import databaseService from '../../services/database.js';
import { pushRouter, appriseRouter } from './notificationRoutes.js';

const app = express();
app.use(express.json());
app.use('/push', pushRouter);
app.use('/apprise', appriseRouter);

describe('notificationRoutes - push', () => {
  beforeEach(() => vi.clearAllMocks());

  it('GET /push/vapid-key returns publicKey and status', async () => {
    mockPush.getPublicKeyAsync.mockResolvedValue('PUBKEY');
    mockPush.getVapidStatusAsync.mockResolvedValue({ configured: true });

    const res = await request(app).get('/push/vapid-key');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ publicKey: 'PUBKEY', status: { configured: true } });
  });

  it('GET /push/status returns vapid status', async () => {
    mockPush.getVapidStatusAsync.mockResolvedValue({ configured: false });

    const res = await request(app).get('/push/status');

    expect(res.body).toEqual({ configured: false });
  });

  it('PUT /push/vapid-subject rejects missing subject', async () => {
    const res = await request(app).put('/push/vapid-subject').send({});
    expect(res.status).toBe(400);
  });

  it('PUT /push/vapid-subject updates subject', async () => {
    mockPush.updateVapidSubject.mockResolvedValue(undefined);

    const res = await request(app)
      .put('/push/vapid-subject')
      .send({ subject: 'mailto:a@b.com' });

    expect(res.status).toBe(200);
    expect(res.body.subject).toBe('mailto:a@b.com');
  });

  it('POST /push/subscribe rejects invalid subscription', async () => {
    const res = await request(app)
      .post('/push/subscribe')
      .send({ sourceId: 's1', subscription: {} });
    expect(res.status).toBe(400);
  });

  it('POST /push/subscribe rejects unknown sourceId', async () => {
    (databaseService.sources.getSource as any).mockResolvedValue(null);

    const res = await request(app)
      .post('/push/subscribe')
      .send({ sourceId: 's1', subscription: { endpoint: 'e', keys: {} } });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Unknown sourceId/);
  });

  it('POST /push/subscribe saves valid subscription', async () => {
    (databaseService.sources.getSource as any).mockResolvedValue({ id: 's1' });
    mockPush.saveSubscription.mockResolvedValue(undefined);

    const res = await request(app)
      .post('/push/subscribe')
      .send({ sourceId: 's1', subscription: { endpoint: 'e', keys: { a: 1 } } });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(mockPush.saveSubscription).toHaveBeenCalled();
  });

  it('POST /push/subscribe answers 400 when the endpoint fails the SSRF check (#6646 N46)', async () => {
    const { SsrfBlockedError } = await import('../utils/ssrfGuard.js');
    (databaseService.sources.getSource as any).mockResolvedValue({ id: 's1' });
    mockPush.saveSubscription.mockRejectedValue(new SsrfBlockedError('Loopback target blocked', 'loopback'));

    const res = await request(app)
      .post('/push/subscribe')
      .send({ sourceId: 's1', subscription: { endpoint: 'https://127.0.0.1:3001/x', keys: { a: 1 } } });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_PUSH_ENDPOINT');
  });

  it('POST /push/unsubscribe rejects missing endpoint', async () => {
    const res = await request(app).post('/push/unsubscribe').send({ sourceId: 's1' });
    expect(res.status).toBe(400);
  });

  it('POST /push/test sends a notification', async () => {
    mockManager.getLocalNodeInfo.mockReturnValue({ longName: 'Node' });
    mockNotif.applyNodeNamePrefixAsync.mockResolvedValue('body');
    mockPush.sendToUser.mockResolvedValue({ sent: 2, failed: 0 });

    const res = await request(app).post('/push/test').send({});

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: true, sent: 2, failed: 0 });
  });

  // The resolver itself (row, else defaults, never another source) is covered
  // against a real database in notificationRoutes.noCrossSource.test.ts; these
  // only pin how the route shapes the resolver's answer.
  it('GET /push/preferences marks an answer that is not a saved row', async () => {
    mockNotif.resolveNotificationPreferencesAsync.mockResolvedValue({
      prefs: { enableWebPush: true, whitelist: ['Hi', 'Help'] },
      origin: 'default',
      legacyMutes: false,
    });

    const res = await request(app).get('/push/preferences');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      enableWebPush: true,
      whitelist: ['Hi', 'Help'],
      usingDefaults: true,
      sourceFallback: false,
      isOverride: false,
      usingMeshDefault: false,
    });
  });

  it('GET /push/preferences returns stored prefs', async () => {
    mockNotif.resolveNotificationPreferencesAsync.mockResolvedValue({
      prefs: { enableWebPush: false },
      origin: 'row',
      legacyMutes: false,
    });

    const res = await request(app).get('/push/preferences?sourceId=src-x');

    expect(res.body).toEqual({ enableWebPush: false, usingDefaults: false, sourceFallback: false, isOverride: true, usingMeshDefault: false });
    expect(mockNotif.resolveNotificationPreferencesAsync).toHaveBeenLastCalledWith(expect.any(Number), 'src-x');
  });

  it('GET /push/preferences?sourceId flags mutes carried from the legacy \'\' row (#5487)', async () => {
    mockNotif.resolveNotificationPreferencesAsync.mockResolvedValue({
      prefs: { enableWebPush: true, mutedChannels: [{ channelId: 2, muteUntil: null }] },
      origin: 'default',
      legacyMutes: true,
    });

    const res = await request(app).get('/push/preferences?sourceId=src-x');

    expect(res.body.sourceFallback).toBe(true);
    expect(res.body.usingDefaults).toBe(true);
  });

  it('POST /push/preferences rejects invalid payload', async () => {
    const res = await request(app).post('/push/preferences').send({ enableWebPush: 'nope' });
    expect(res.status).toBe(400);
  });

  it('POST /push/preferences saves valid prefs', async () => {
    mockNotif.saveUserNotificationPreferencesAsync.mockResolvedValue(true);

    const res = await request(app).post('/push/preferences').send({
      enableWebPush: true,
      enableApprise: false,
      enabledChannels: [],
      enableDirectMessages: true,
      notifyOnEmoji: true,
      notifyOnMqtt: true,
      notifyOnNewNode: true,
      notifyOnTraceroute: true,
      notifyOnInactiveNode: false,
      notifyOnServerEvents: false,
      prefixWithNodeName: false,
      whitelist: [],
      blacklist: [],
    });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(mockNotif.saveUserNotificationPreferencesAsync).toHaveBeenCalled();
  });

  /**
   * Waypoint arrival alerts (#4750). The validation here is the only thing
   * between a typo and a setting that reads "on" while matching nothing (a
   * zero radius) or matching everything (no radius at all).
   */
  describe('waypoint preferences', () => {
    const base = {
      enableWebPush: true,
      enableApprise: false,
      enabledChannels: [],
      enableDirectMessages: true,
      notifyOnEmoji: true,
      notifyOnMqtt: true,
      notifyOnNewNode: true,
      notifyOnTraceroute: true,
      notifyOnInactiveNode: false,
      notifyOnServerEvents: false,
      prefixWithNodeName: false,
      whitelist: [],
      blacklist: [],
    };
    const post = (over: Record<string, unknown>) =>
      request(app).post('/push/preferences').send({ ...base, ...over });

    beforeEach(() => mockNotif.saveUserNotificationPreferencesAsync.mockResolvedValue(true));

    it('defaults the flag OFF and the radius to 10 km for a client that omits them', async () => {
      const res = await post({});
      expect(res.status).toBe(200);
      const saved = mockNotif.saveUserNotificationPreferencesAsync.mock.calls[0][1];
      expect(saved.notifyOnWaypoint).toBe(false);
      expect(saved.waypointRadiusKm).toBe(10);
      expect(saved.waypointCenterLat).toBeNull();
      expect(saved.waypointCenterLon).toBeNull();
    });

    it('saves an opted-in radius and centre', async () => {
      const res = await post({
        notifyOnWaypoint: true,
        waypointRadiusKm: 2.5,
        waypointCenterLat: 26.12,
        waypointCenterLon: -80.14,
      });
      expect(res.status).toBe(200);
      const saved = mockNotif.saveUserNotificationPreferencesAsync.mock.calls[0][1];
      expect(saved).toMatchObject({
        notifyOnWaypoint: true,
        waypointRadiusKm: 2.5,
        waypointCenterLat: 26.12,
        waypointCenterLon: -80.14,
      });
    });

    it('rejects a non-boolean flag', async () => {
      expect((await post({ notifyOnWaypoint: 'yes' })).status).toBe(400);
    });

    it('saves the MeshCore mention flag, off unless sent', async () => {
      expect((await post({})).status).toBe(200);
      expect(mockNotif.saveUserNotificationPreferencesAsync.mock.calls[0][1].notifyOnMention).toBe(false);
      expect((await post({ notifyOnMention: true })).status).toBe(200);
      expect(mockNotif.saveUserNotificationPreferencesAsync.mock.calls[1][1].notifyOnMention).toBe(true);
      expect((await post({ notifyOnMention: 'yes' })).status).toBe(400);
    });

    it('saves the automatic-trace flag, off unless sent (M3)', async () => {
      expect((await post({})).status).toBe(200);
      expect(mockNotif.saveUserNotificationPreferencesAsync.mock.calls[0][1].notifyOnAutoTrace).toBe(false);
      expect((await post({ notifyOnAutoTrace: true })).status).toBe(200);
      expect(mockNotif.saveUserNotificationPreferencesAsync.mock.calls[1][1].notifyOnAutoTrace).toBe(true);
      expect((await post({ notifyOnAutoTrace: 'yes' })).status).toBe(400);
    });

    it('rejects a zero or negative radius, which would silently match nothing', async () => {
      expect((await post({ waypointRadiusKm: 0 })).status).toBe(400);
      expect((await post({ waypointRadiusKm: -5 })).status).toBe(400);
    });

    it('rejects a radius larger than the planet', async () => {
      expect((await post({ waypointRadiusKm: 99999 })).status).toBe(400);
    });

    it('rejects half a centre — a radius with no origin', async () => {
      expect((await post({ waypointCenterLat: 26.12 })).status).toBe(400);
      expect((await post({ waypointCenterLon: -80.14 })).status).toBe(400);
    });

    it('rejects out-of-range coordinates', async () => {
      expect((await post({ waypointCenterLat: 91, waypointCenterLon: 0 })).status).toBe(400);
      expect((await post({ waypointCenterLat: 0, waypointCenterLon: 181 })).status).toBe(400);
    });

    it('accepts an explicit null centre as "use this source\'s own node"', async () => {
      const res = await post({
        notifyOnWaypoint: true,
        waypointCenterLat: null,
        waypointCenterLon: null,
      });
      expect(res.status).toBe(200);
      const saved = mockNotif.saveUserNotificationPreferencesAsync.mock.calls[0][1];
      expect(saved.waypointCenterLat).toBeNull();
    });
  });

  it('GET /push/preferences includes the waypoint defaults', async () => {
    const { defaultNotificationPreferences } = await import('../../utils/notificationDefaults.js');
    mockNotif.resolveNotificationPreferencesAsync.mockResolvedValue({
      prefs: defaultNotificationPreferences(),
      origin: 'default',
      legacyMutes: false,
    });
    const res = await request(app).get('/push/preferences');
    expect(res.body.notifyOnWaypoint).toBe(false);
    expect(res.body.waypointRadiusKm).toBe(10);
  });
});

describe('notificationRoutes - apprise', () => {
  beforeEach(() => vi.clearAllMocks());

  it('GET /apprise/status returns availability and settings', async () => {
    mockApprise.isAvailable.mockReturnValue(true);
    (databaseService.settings.getSetting as any).mockImplementation(async (key: string) => {
      if (key === 'apprise_enabled') return 'true';
      if (key === 'appriseApiServerUrl') return 'http://x:8000';
      return null;
    });

    const res = await request(app).get('/apprise/status');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ available: true, enabled: true, url: 'http://x:8000' });
  });

  it('GET /apprise/status reports the endpoint a real send would actually use (#4442) — not the fictional apprise_url key', async () => {
    // `apprise_url` has no global writer anywhere in the repo (it is written
    // only per-source, via getSettingForSource) — this test pins that the
    // endpoint resolves through appriseApiServerUrl, ignoring a stray global
    // `apprise_url` row.
    mockApprise.isAvailable.mockReturnValue(true);
    (databaseService.settings.getSetting as any).mockImplementation(async (key: string) => {
      if (key === 'apprise_url') return 'http://should-be-ignored:9999';
      if (key === 'appriseApiServerUrl') return 'http://real-server.example.com';
      return null;
    });

    const res = await request(app).get('/apprise/status');

    expect(res.status).toBe(200);
    expect(res.body.url).toBe('http://real-server.example.com');
  });

  it('GET /apprise/status falls back to the bundled localhost default when nothing is configured', async () => {
    mockApprise.isAvailable.mockReturnValue(true);
    (databaseService.settings.getSetting as any).mockResolvedValue(null);
    const previousEnv = process.env.APPRISE_URL;
    delete process.env.APPRISE_URL;

    const res = await request(app).get('/apprise/status');

    expect(res.status).toBe(200);
    expect(res.body.url).toBe('http://localhost:8000');

    if (previousEnv !== undefined) process.env.APPRISE_URL = previousEnv;
  });

  it('POST /apprise/test rejects missing sourceId', async () => {
    const res = await request(app).post('/apprise/test').send({});
    expect(res.status).toBe(400);
  });

  it('POST /apprise/test reports when no urls configured', async () => {
    (databaseService.sources.getSource as any).mockResolvedValue({ id: 's1', name: 'S1' });
    mockNotif.getUserNotificationPreferencesAsync.mockResolvedValue({ appriseUrls: [] });

    const res = await request(app).post('/apprise/test').send({ sourceId: 's1' });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(false);
    expect(res.body.message).toMatch(/No Apprise URLs/);
  });

  it('POST /apprise/test sends to configured urls', async () => {
    (databaseService.sources.getSource as any).mockResolvedValue({ id: 's1', name: 'S1' });
    mockNotif.getUserNotificationPreferencesAsync.mockResolvedValue({ appriseUrls: ['ntfy://x'] });
    mockManager.getLocalNodeInfo.mockReturnValue({ longName: 'Node' });
    mockNotif.applyNodeNamePrefixAsync.mockResolvedValue('body');
    mockApprise.sendNotificationToUrls.mockResolvedValue(true);

    const res = await request(app).post('/apprise/test').send({ sourceId: 's1' });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(mockApprise.sendNotificationToUrls).toHaveBeenCalled();
  });

  it('POST /apprise/configure rejects non-array urls', async () => {
    const res = await request(app).post('/apprise/configure').send({ urls: 'x' });
    expect(res.status).toBe(400);
  });

  it('POST /apprise/configure rejects disallowed schemes', async () => {
    const res = await request(app)
      .post('/apprise/configure')
      .send({ urls: ['evilscheme://x'] });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/disallowed/i);
  });

  it('POST /apprise/configure accepts allowed schemes', async () => {
    mockApprise.configureUrls.mockResolvedValue({ success: true });

    const res = await request(app)
      .post('/apprise/configure')
      .send({ urls: ['ntfy://topic', 'discord://id/token'] });

    expect(res.status).toBe(200);
    expect(mockApprise.configureUrls).toHaveBeenCalledWith(['ntfy://topic', 'discord://id/token']);
  });

  it('PUT /apprise/enabled rejects non-boolean', async () => {
    const res = await request(app).put('/apprise/enabled').send({ enabled: 'yes' });
    expect(res.status).toBe(400);
  });

  it('PUT /apprise/enabled saves enabled flag', async () => {
    (databaseService.settings.setSetting as any).mockResolvedValue(undefined);

    const res = await request(app).put('/apprise/enabled').send({ enabled: true });

    expect(res.status).toBe(200);
    expect(res.body.enabled).toBe(true);
    expect(databaseService.settings.setSetting).toHaveBeenCalledWith('apprise_enabled', 'true');
  });
});
