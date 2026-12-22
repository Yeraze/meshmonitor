/**
 * @vitest-environment jsdom
 *
 * MeshCore times follow the user's time and date format (#6365), as the
 * Meshtastic pages do, instead of the browser's locale: a region feed line
 * and Auto-announce's "Last Announcement".
 */
import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { athensFixture as A } from '../../__fixtures__/athens';
import { mcAutomations, regionFeedFixtures, REGION_FEED_ID } from '../../__fixtures__/meshcoreTools';
import { HELTEC, renderMeshCore } from './renderMeshCore';

vi.mock('../../../contexts/WebSocketContext', async (orig) => (await import('./mocks')).wsMock(orig));

const settings = (timeFormat: '12' | '24', dateFormat: string) => ({
  'GET /api/settings': () => ({ ...A.settings, timeFormat, dateFormat }),
});
const two = (n: number) => String(n).padStart(2, '0');

describe('MeshCore times follow the user\'s format', () => {
  it('a region feed line shows its time in 24 h', async () => {
    renderMeshCore(`/source/${REGION_FEED_ID}`, { fixtures: { ...regionFeedFixtures(), ...settings('24', 'DD/MM/YYYY') } });
    const line = (await screen.findByText(/Morning, anyone on the coast road\?/)).parentElement!;
    expect(line).toHaveTextContent(/10:02/);
    expect(line.textContent).not.toMatch(/AM|PM/);
  });

  it('a region feed line shows its time in 12 h', async () => {
    renderMeshCore(`/source/${REGION_FEED_ID}`, { fixtures: { ...regionFeedFixtures(), ...settings('12', 'MM/DD/YYYY') } });
    const line = (await screen.findByText(/Morning, anyone on the coast road\?/)).parentElement!;
    expect(line).toHaveTextContent(/10:02\s?AM/);
  });

  it('Auto-announce\'s last announcement uses the date and 24 h formats', async () => {
    renderMeshCore(`${HELTEC}/automations/auto-announce`, { fixtures: settings('24', 'DD/MM/YYYY') });
    const p = await screen.findByText(/^Last Announcement:/);
    const d = new Date(mcAutomations.announce.lastRunAt);
    const date = `${two(d.getDate())}/${two(d.getMonth() + 1)}/${d.getFullYear()}`;
    expect(p).toHaveTextContent(`Last Announcement: ${date} ${two(d.getHours())}:${two(d.getMinutes())}`);
  });

  it('Auto-announce\'s last announcement uses the date and 12 h formats', async () => {
    renderMeshCore(`${HELTEC}/automations/auto-announce`, { fixtures: settings('12', 'YYYY-MM-DD') });
    const p = await screen.findByText(/^Last Announcement:/);
    const d = new Date(mcAutomations.announce.lastRunAt);
    const date = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
    const hour = d.getHours() % 12 || 12;
    expect(p.textContent).toMatch(new RegExp(`^Last Announcement: ${date} ${hour}:${two(d.getMinutes())}\\s(AM|PM)$`));
  });
});
