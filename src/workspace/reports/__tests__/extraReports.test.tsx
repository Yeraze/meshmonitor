/**
 * @vitest-environment jsdom
 *
 * Reports carries Classic's three reports the registry leaves to the Classic
 * tab: Walkabout (signed-in users), Direct RF Contacts (everyone) and Firmware
 * Status (admins), in Classic's card order and behind Classic's gates. Each
 * opens Classic's report as-is under the Reports frame. None sends anything.
 */
import type { ReactNode } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import { renderReports } from './renderReports';

vi.mock('../../../contexts/WebSocketContext', async (orig) => ({
  ...(await orig<object>()),
  WebSocketProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

const list = () => screen.findByRole('table', { name: 'Analysis & Reports' }, { timeout: 8000 });
const names = async () => within(await list()).getAllByRole('link').map((a) => a.textContent).filter((n) => n !== 'Open');

describe('the extra reports', () => {
  it("an admin sees all three, in Classic's order", async () => {
    renderReports('/overview/reports');
    const all = await names();
    expect(all.indexOf('Walkabout')).toBeGreaterThan(-1);
    expect(all.indexOf('Direct RF Contacts')).toBe(all.indexOf('Walkabout') + 1);
    expect(all.indexOf('Traceroute Explorer')).toBe(all.indexOf('Direct RF Contacts') + 1);
    expect(all.at(-1)).toBe('Firmware Status');
    expect(within(await list()).getByRole('link', { name: 'Walkabout' })).toHaveAttribute('href', '/overview/reports/walkabout');
  });

  it('a signed-in user who is not an admin has no Firmware Status in the list', async () => {
    renderReports('/overview/reports', { permissions: { bySource: {} } });
    const all = await names();
    expect(all).toContain('Walkabout');
    expect(all).not.toContain('Firmware Status');
  });

  it("that user's link to Firmware Status goes back to the list", async () => {
    renderReports('/overview/reports/firmware-status', { permissions: { bySource: {} } });
    await list();
    expect(screen.queryByRole('heading', { level: 2, name: /Firmware Status/ })).toBeNull();
  });

  it('a signed-out viewer has neither Walkabout nor Firmware Status', async () => {
    renderReports('/overview/reports', { anonymous: true });
    const all = await names();
    expect(all).toContain('Direct RF Contacts');
    expect(all).not.toContain('Walkabout');
    expect(all).not.toContain('Firmware Status');
  });

  it.each([
    ['walkabout', /Walkabout/],
    ['direct-rf', /Direct RF Contacts/],
    ['firmware-status', /Firmware Status/],
  ])('/overview/reports/%s opens the report', async (slug, heading) => {
    renderReports(`/overview/reports/${slug}`);
    expect(await screen.findByRole('heading', { level: 2, name: heading }, { timeout: 8000 })).toBeInTheDocument();
  });
});
