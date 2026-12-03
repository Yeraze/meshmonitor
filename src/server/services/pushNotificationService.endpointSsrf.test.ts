/**
 * Push endpoint SSRF checks (#6646 N46).
 *
 * The endpoint comes from the browser, and web-push later POSTs to it from the
 * server, so it must be an https URL on a public host: checked when saved or
 * renewed, and again (IP literals, plus a pinned agent) when sent to.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  sendNotification: vi.fn(),
  removeSubscription: vi.fn(),
  saveSubscription: vi.fn(),
  getSubscriptionsByEndpoint: vi.fn(),
  lookup: vi.fn(),
}));

vi.mock('node:dns/promises', () => ({ lookup: h.lookup }));

vi.mock('web-push', () => ({
  sendNotification: h.sendNotification,
  setVapidDetails: vi.fn(),
  generateVAPIDKeys: vi.fn(() => ({ publicKey: 'pub', privateKey: 'priv' })),
}));

vi.mock('../../services/database.js', () => ({
  default: {
    notificationsRepo: {
      removeSubscription: h.removeSubscription,
      saveSubscription: h.saveSubscription,
      getSubscriptionsByEndpoint: h.getSubscriptionsByEndpoint,
      removeSubscriptionRow: vi.fn(),
      updateSubscriptionLastUsed: vi.fn(),
    },
    settings: { getSetting: vi.fn().mockResolvedValue(null), setSetting: vi.fn() },
    waitForReady: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock('../../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('../meshtasticManager.js', () => ({ fallbackManager: { getLocalNodeInfo: vi.fn() } }));
vi.mock('../sourceManagerRegistry.js', () => ({ sourceManagerRegistry: {} }));
vi.mock('../sourceManagerTypes.js', () => ({ getPrimaryMeshtasticManager: () => undefined }));

import { pushNotificationService, assertSafePushEndpoint } from './pushNotificationService.js';
import { SsrfBlockedError } from '../utils/ssrfGuard.js';

const KEYS = { p256dh: 'p', auth: 'a' };

beforeEach(() => {
  vi.clearAllMocks();
  h.lookup.mockResolvedValue([{ address: '142.250.80.10', family: 4 }]);
  h.removeSubscription.mockResolvedValue(undefined);
  h.saveSubscription.mockResolvedValue(undefined);
  h.getSubscriptionsByEndpoint.mockResolvedValue([]);
});

describe('assertSafePushEndpoint', () => {
  it('accepts an https endpoint on a public host', async () => {
    await expect(assertSafePushEndpoint('https://fcm.googleapis.com/fcm/send/abc')).resolves.toBeUndefined();
  });

  it('rejects http', async () => {
    await expect(assertSafePushEndpoint('http://fcm.googleapis.com/x')).rejects.toMatchObject({ reason: 'bad_protocol' });
  });

  it('rejects a host that resolves to a private address', async () => {
    h.lookup.mockResolvedValue([{ address: '10.0.0.5', family: 4 }]);
    await expect(assertSafePushEndpoint('https://intranet.example/x')).rejects.toMatchObject({ reason: 'private' });
  });

  it('rejects loopback and metadata literals', async () => {
    await expect(assertSafePushEndpoint('https://127.0.0.1:3001/api')).rejects.toBeInstanceOf(SsrfBlockedError);
    await expect(assertSafePushEndpoint('https://169.254.169.254/')).rejects.toBeInstanceOf(SsrfBlockedError);
  });
});

describe('saveSubscription / renewSubscription', () => {
  it('refuses to store an unsafe endpoint', async () => {
    await expect(
      pushNotificationService.saveSubscription(1, { endpoint: 'https://127.0.0.1:3001/api/x', keys: KEYS } as any, 'ua', 'src'),
    ).rejects.toBeInstanceOf(SsrfBlockedError);
    expect(h.saveSubscription).not.toHaveBeenCalled();
  });

  it('stores a public https endpoint', async () => {
    await pushNotificationService.saveSubscription(1, { endpoint: 'https://fcm.googleapis.com/x', keys: KEYS } as any, 'ua', 'src');
    expect(h.saveSubscription).toHaveBeenCalledTimes(1);
  });

  it('refuses to renew onto an unsafe endpoint', async () => {
    await expect(
      pushNotificationService.renewSubscription('https://fcm.googleapis.com/old', { endpoint: 'http://192.168.1.1/', keys: KEYS } as any, 1, 'ua'),
    ).rejects.toBeInstanceOf(SsrfBlockedError);
    expect(h.getSubscriptionsByEndpoint).not.toHaveBeenCalled();
  });
});

describe('sendToSubscription', () => {
  beforeEach(() => {
    (pushNotificationService as any).isConfigured = true;
  });

  it('drops a stored row whose endpoint is a private IP literal, without sending', async () => {
    const ok = await pushNotificationService.sendToSubscription(
      { id: 9, endpoint: 'https://10.0.0.5/push', p256dhKey: 'p', authKey: 'a' } as any,
      { title: 't', body: 'b' },
    );
    expect(ok).toBe(false);
    expect(h.sendNotification).not.toHaveBeenCalled();
    expect(h.removeSubscription).toHaveBeenCalledWith('https://10.0.0.5/push', undefined);
  });

  it('sends through the pinned agent', async () => {
    h.sendNotification.mockResolvedValue({});
    const ok = await pushNotificationService.sendToSubscription(
      { id: 9, endpoint: 'https://fcm.googleapis.com/x', p256dhKey: 'p', authKey: 'a' } as any,
      { title: 't', body: 'b' },
    );
    expect(ok).toBe(true);
    expect(h.sendNotification.mock.calls[0][2].agent).toBeDefined();
  });
});
