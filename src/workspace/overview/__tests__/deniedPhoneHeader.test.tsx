/**
 * @vitest-environment jsdom
 *
 * #6365 U41: on the phone, Users and Audit log keep their header with Back to
 * Overview when the viewer may not open them, as their own pages do.
 */
import type { ReactNode } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import { renderUsers } from './renderUsers';

vi.mock('../../../contexts/WebSocketContext', async (orig) => ({
  ...(await orig<object>()),
  WebSocketProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

const NOBODY = { global: { messages: { read: true, write: false } }, bySource: {} };

describe('phone header on a denied page', () => {
  it('Users: the denial sits under a header with Back to Overview', async () => {
    renderUsers('/overview/users', { phone: true, permissions: NOBODY });
    expect(await screen.findByText('Access denied. Admin privileges required.', {}, { timeout: 5000 })).toBeInTheDocument();
    const header = screen.getByRole('heading', { name: 'Users' }).closest('header') as HTMLElement;
    expect(within(header).getByRole('link', { name: /Overview/ })).toHaveAttribute('href', '/overview');
  });

  it('Audit log: the denial sits under a header with Back to Overview', async () => {
    renderUsers('/overview/audit', { phone: true, permissions: NOBODY });
    expect(await screen.findByText('You do not have permission to view audit logs.', {}, { timeout: 5000 })).toBeInTheDocument();
    const header = screen.getByRole('heading', { name: 'Audit Log' }).closest('header') as HTMLElement;
    expect(within(header).getByRole('link', { name: /Overview/ })).toHaveAttribute('href', '/overview');
  });

  it('desktop keeps the bare denial (the shell has the way back)', async () => {
    renderUsers('/overview/users', { permissions: NOBODY });
    expect(await screen.findByText('Access denied. Admin privileges required.', {}, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Users' })).toBeNull();
  });
});
