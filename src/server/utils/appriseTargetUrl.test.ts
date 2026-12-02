/** Per-user Apprise target URL checks (#6646 N46). */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('node:dns/promises', () => ({ lookup: vi.fn() }));

import { lookup } from 'node:dns/promises';
import { assertSafeAppriseTargetUrl } from './appriseTargetUrl.js';

const mockedLookup = lookup as unknown as ReturnType<typeof vi.fn>;

beforeEach(() => {
  mockedLookup.mockReset();
  mockedLookup.mockResolvedValue([{ address: '192.168.1.20', family: 4 }]);
});

describe('assertSafeAppriseTargetUrl', () => {
  it('allows token-style service URLs without resolving them', async () => {
    await expect(assertSafeAppriseTargetUrl('tgram://123456789:ABCdef/987654')).resolves.toBeUndefined();
    await expect(assertSafeAppriseTargetUrl('discord://webhook_id/webhook_token')).resolves.toBeUndefined();
    await expect(assertSafeAppriseTargetUrl('mailto://user:pass@gmail.com')).resolves.toBeUndefined();
    expect(mockedLookup).not.toHaveBeenCalled();
  });

  it('allows a generic webhook on the LAN', async () => {
    await expect(assertSafeAppriseTargetUrl('json://homeassistant.lan:8123/api/webhook/x')).resolves.toBeUndefined();
  });

  it('refuses a generic webhook that resolves to loopback', async () => {
    mockedLookup.mockResolvedValue([{ address: '127.0.0.1', family: 4 }]);
    await expect(assertSafeAppriseTargetUrl('json://me.example/api')).rejects.toMatchObject({ reason: 'loopback' });
  });

  it('refuses loopback and metadata literals on any scheme', async () => {
    await expect(assertSafeAppriseTargetUrl('json://127.0.0.1:3001/api/settings')).rejects.toMatchObject({ reason: 'loopback' });
    await expect(assertSafeAppriseTargetUrl('ntfy://localhost:3001/topic')).rejects.toMatchObject({ reason: 'loopback' });
    await expect(assertSafeAppriseTargetUrl('forms://169.254.169.254/latest')).rejects.toMatchObject({ reason: 'blocked_host' });
    await expect(assertSafeAppriseTargetUrl('gotify://user@[::1]:80/token')).rejects.toMatchObject({ reason: 'loopback' });
  });

  it('refuses file:// and junk', async () => {
    await expect(assertSafeAppriseTargetUrl('file:///etc/passwd')).rejects.toMatchObject({ reason: 'bad_protocol' });
    await expect(assertSafeAppriseTargetUrl('not a url')).rejects.toMatchObject({ reason: 'invalid_url' });
  });
});
