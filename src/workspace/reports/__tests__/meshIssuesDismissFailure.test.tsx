/**
 * @vitest-environment jsdom
 *
 * #6365: the phone finding sheet closed as soon as Dismiss or Restore was
 * pressed, before the request settled, and the shared report hook dropped
 * every failure but a 403. A failed Dismiss now keeps the sheet open and
 * says why; a successful one still closes it.
 */
import type { ReactNode } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { DEFAULT_MESH_ISSUES_FILTERS } from '../../../components/Analysis/meshIssues/grouping';
import { renderReports, reply, type ReportsOptions } from './renderReports';

vi.mock('../../../contexts/WebSocketContext', async (orig) => ({
  ...(await orig<object>()),
  WebSocketProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

const ROUTE = '/overview/reports/mesh-issues';
const VIEW: ReportsOptions['meshIssuesView'] = {
  expandedTypes: ['B1_router_cluster', 'C2_over_broadcasting'],
  filters: { ...DEFAULT_MESH_ISSUES_FILTERS, includeDismissed: true },
};

describe('phone Mesh Issues: a failed Dismiss', () => {
  it('keeps the sheet open and says why', async () => {
    renderReports(ROUTE, { phone: true, meshIssuesView: VIEW, fixtures: { 'POST /api/analysis/mesh-issues/:id/dismiss': () => reply(500, { error: 'database is locked' }) } });
    const list = await screen.findByRole('list', { name: 'B1 Router cluster' }, { timeout: 5000 });
    fireEvent.click(within(list).getByText('Cluster of 2'));
    const sheet = await screen.findByRole('dialog');
    fireEvent.click(within(sheet).getByRole('button', { name: 'Dismiss' }));
    expect(await within(sheet).findByRole('alert')).toHaveTextContent('database is locked');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await waitFor(() => expect(within(sheet).getByRole('button', { name: 'Dismiss' })).toBeEnabled());
  });
});
