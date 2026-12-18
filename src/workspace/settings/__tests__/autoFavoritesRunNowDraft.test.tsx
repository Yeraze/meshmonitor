/**
 * @vitest-environment jsdom
 *
 * #6365: Run Cycle Now runs the server's saved auto-favorite config, so with
 * unsaved edits on the page its confirm counted sends from settings the run
 * would not use. Run now waits for Save (or Discard) and says why; the
 * unsaved draft asks before a link leaves the page, like the other pages.
 */
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { SOURCE_IDS } from '../../__fixtures__/athens';
import { clearRemote } from '../remote/remoteTargetStore';
import { g2, renderSettings } from './renderSettings';
import { NODE, remoteFixtures } from './remoteFixtures';

vi.mock('../../../contexts/WebSocketContext', async (orig) => ({
  ...(await orig<object>()),
  WebSocketProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('../../../App', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('app') }));

beforeEach(() => clearRemote(SOURCE_IDS.g2));
afterEach(() => vi.restoreAllMocks());

const T = { timeout: 10_000 };
const route = `${g2}/settings/node-management?node=${NODE}`;
const MAX_NEW = 'Maximum new neighbors per cycle';
const runNow = () => screen.getByRole('button', { name: /Run Cycle Now/ });

describe('Automatic Favorites with unsaved edits', () => {
  it('Run Cycle Now is off with a reason until the draft is saved', async () => {
    renderSettings(route, { fixtures: remoteFixtures({ 'PUT /api/admin/auto-favorite-targets/:n': () => ({ success: true }) }) });
    const max = await screen.findByLabelText(MAX_NEW, {}, T);
    expect(runNow()).toBeEnabled();
    fireEvent.change(max, { target: { value: '5' } });
    fireEvent.blur(max);
    await waitFor(() => expect(runNow()).toBeDisabled());
    expect(screen.getByText('Save or discard your changes first: Run Cycle Now uses the saved settings.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save Settings' }));
    await screen.findByText('Auto-favorite settings saved', {}, T);
    await waitFor(() => expect(runNow()).toBeEnabled());
  }, 30_000);

  it('an unsaved draft asks before a link leaves the page', async () => {
    renderSettings(route, { fixtures: remoteFixtures() });
    fireEvent.click(await screen.findByRole('switch', { name: /Enable automatic favorites management/ }, T));
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Settings' })).getAllByRole('link')[0]);
    const sheet = await screen.findByRole('dialog', { name: 'Discard unsaved changes?' }, T);
    expect(sheet).toHaveTextContent('Enable automatic favorites management');
  }, 30_000);
});
