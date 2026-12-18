/**
 * A refused waypoint write shows the server's reason (#6365). The send routes
 * now sit behind the device rate limiter, whose 429 body is JSON; the editor
 * sheets (Classic and Workspace) show the thrown Error's message, so it must be
 * the `error` text, not the raw JSON body.
 *
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../init', () => ({ appBasename: '' }));

import { createWaypoint, updateWaypoint, deleteWaypoint } from './useWaypoints';

const fetchMock = vi.fn();

function reply(status: number, body: string) {
  return { ok: status < 400, status, text: async () => body, json: async () => JSON.parse(body) };
}

beforeEach(() => {
  fetchMock.mockReset();
  global.fetch = fetchMock as any;
});

const limited = JSON.stringify({ error: 'Too many device operations, please slow down', retryAfter: '1 minute' });

describe('waypoint write errors', () => {
  it.each([
    ['create', () => createWaypoint('src-a', { lat: 1, lon: 2 } as any)],
    ['update', () => updateWaypoint('src-a', 7, { name: 'x' })],
    ['delete', () => deleteWaypoint('src-a', 7)],
  ])('%s rejects with the server error message on a 429', async (_label, call) => {
    fetchMock.mockResolvedValue(reply(429, limited));
    await expect(call()).rejects.toThrow(/^Too many device operations, please slow down$/);
  });

  it('keeps a plain-text body as the message', async () => {
    fetchMock.mockResolvedValue(reply(502, 'Bad Gateway'));
    await expect(createWaypoint('src-a', { lat: 1, lon: 2 } as any)).rejects.toThrow(/^Bad Gateway$/);
  });

  it('falls back to the HTTP status for an empty body', async () => {
    fetchMock.mockResolvedValue(reply(500, ''));
    await expect(deleteWaypoint('src-a', 7)).rejects.toThrow(/^HTTP 500$/);
  });
});
