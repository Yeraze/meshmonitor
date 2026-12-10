/**
 * @vitest-environment jsdom
 *
 * The Coverage page carries Classic's imports and walkabout view for
 * signed-in users: Import (upload a coverage CSV), the Imports panel, the
 * "imported" filter, and a Walkabout view that swaps the map for today's
 * walkabout panel, hiding Export and Import as Classic does. Opening the page
 * writes nothing; signed-out viewers get neither.
 */
import type { ReactNode } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { renderReports } from './renderReports';

vi.mock('../../../contexts/WebSocketContext', async (orig) => ({
  ...(await orig<object>()),
  WebSocketProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('../../../components/Analysis/CoverageMap', () => ({
  CoverageMap: ({ fixes }: { fixes: unknown[] }) => <div data-testid="coverage-map">{fixes.length} fixes</div>,
}));

const ROUTE = '/overview/reports/coverage';
const nonGets = () => vi.mocked(fetch).mock.calls.filter(([, i]) => (i?.method ?? 'GET') !== 'GET');

describe('coverage imports and the walkabout view', () => {
  it('a signed-in user has Import, the Imports panel and the Walkabout view; opening writes nothing', async () => {
    renderReports(ROUTE);
    await screen.findByTestId('coverage-map', {}, { timeout: 8000 });
    expect(screen.getByRole('button', { name: 'Import' })).toBeInTheDocument();
    expect(await screen.findByText('Imports')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Walkabout' })).toBeInTheDocument();
    expect(nonGets()).toEqual([]);
  });

  it("Walkabout swaps the map for today's walkabout panel and hides Export and Import", async () => {
    renderReports(ROUTE);
    await screen.findByTestId('coverage-map', {}, { timeout: 8000 });
    fireEvent.click(screen.getByRole('button', { name: 'Walkabout' }));
    expect(await screen.findByText('All sessions in range')).toBeInTheDocument();
    expect(screen.queryByTestId('coverage-map')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Import' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Export/ })).toBeNull();
  });

  it('a signed-out viewer gets neither', async () => {
    renderReports(ROUTE, { anonymous: true, permissions: { global: {}, bySource: { 'src-g2': { nodes: { read: true, write: false } } } } });
    await screen.findByRole('heading', { level: 1, name: 'Coverage Report' }, { timeout: 8000 });
    expect(screen.queryByRole('button', { name: 'Import' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Walkabout' })).toBeNull();
  });
});
