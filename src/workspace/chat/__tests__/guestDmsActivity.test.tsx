/**
 * @vitest-environment jsdom
 *
 * U25 (#6365): a guest has no DMs or Activity tab, but the URLs still open.
 * Those pages then offer no write actions: no compose, Mark all read, ⋮ menu
 * or push links, under the tab bar's own gate (signed in). Signed-in viewers
 * keep them.
 */
import type { ReactNode } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { SOURCE_IDS } from '../../__fixtures__/athens';
import { renderChat } from './renderChat';

vi.mock('../../../contexts/WebSocketContext', async (orig) => ({
  ...(await orig<object>()),
  WebSocketProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('../../../App', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('app') }));

const R = { read: true, write: false };
const g2 = `/source/${SOURCE_IDS.g2}`;
const guest = { anonymous: true, permissions: { bySource: { [SOURCE_IDS.g2]: { nodes: R, messages: R, channel_0: R } } } };
const noActivity = { 'GET /api/sources/:id/activity': () => ({ success: true, data: { items: [], nextBefore: null } }) };

describe('a guest on the DM inbox', () => {
  it.each([true, false])('phone %s: no compose and no Mark All Read', async (phone) => {
    renderChat(`${g2}/dms`, { ...guest, phone });
    await screen.findByRole('heading', { level: 1, name: 'Direct messages' });
    await screen.findByPlaceholderText('Filter nodes or messages...');
    expect(screen.queryByRole('button', { name: 'Message a node' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Mark All Read/ })).toBeNull();
  });

  it('a signed-in viewer keeps both', async () => {
    renderChat(`${g2}/dms`, { phone: true });
    expect(await screen.findByRole('button', { name: 'Message a node' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Mark All Read/ })).toBeInTheDocument();
  });
});

describe('a guest on Activity', () => {
  it('phone: no ⋮ menu and no push link', async () => {
    renderChat(`${g2}/activity`, { ...guest, phone: true, fixtures: noActivity });
    await screen.findByRole('heading', { level: 1, name: 'Activity' });
    await screen.findByText(/^Nothing about Station G2 yet/);
    expect(screen.queryByRole('button', { name: 'Options' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Choose what also pushes to this phone' })).toBeNull();
  });

  it('desktop: no Mark all read and no push line', async () => {
    renderChat(`${g2}/activity`, { ...guest, fixtures: noActivity });
    await screen.findByRole('heading', { level: 1, name: 'Activity' });
    await screen.findByText(/^Nothing about Station G2 yet/);
    expect(screen.queryByRole('button', { name: 'Mark all read' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Settings › Notifications' })).toBeNull();
  });

  it('a signed-in viewer keeps the ⋮ menu and the push link', async () => {
    renderChat(`${g2}/activity`, { phone: true, fixtures: noActivity });
    expect(await screen.findByRole('button', { name: 'Options' })).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'Choose what also pushes to this phone' })).toBeInTheDocument();
  });
});
