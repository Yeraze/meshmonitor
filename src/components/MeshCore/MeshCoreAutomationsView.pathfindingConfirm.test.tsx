/**
 * @vitest-environment jsdom
 *
 * Turning Auto-Pathfinding on asks the user to accept its flood traffic first.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('react-i18next', async () => {
  const { createReactI18nextMock } = await import('../../test/mockI18n');
  return createReactI18nextMock();
});
vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ hasPermission: () => true }),
}));
vi.mock('../ToastContainer', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../../hooks/useSaveBar', () => ({ useSaveBar: vi.fn() }));

const { emptyFetch } = vi.hoisted(() => ({
  emptyFetch: () => Promise.resolve({ ok: false, status: 404, json: async () => ({}) }),
}));
vi.mock('../../hooks/useCsrfFetch', () => ({ useCsrfFetch: () => emptyFetch }));

import { MeshCoreAutomationsView } from './MeshCoreAutomationsView';

function renderView() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <MeshCoreAutomationsView baseUrl="" sourceId="src-1" />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return () =>
    document.querySelector('#meshcore-automation-pathfinding input[type="checkbox"]') as HTMLInputElement;
}

beforeEach(() => {
  (globalThis as { fetch: unknown }).fetch = vi.fn().mockImplementation(emptyFetch);
  (window as unknown as { scrollTo: () => void }).scrollTo = vi.fn();
});

describe('MeshCore Auto-Pathfinding enable confirm', () => {
  it('asks first and stays off on cancel', async () => {
    const master = renderView();
    expect(master().checked).toBe(false);
    fireEvent.click(master());
    expect(await screen.findByText(/significant amount of flood traffic/)).toBeInTheDocument();
    expect(master().checked).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: /cancel/i }));
    await waitFor(() => expect(screen.queryByText(/significant amount of flood traffic/)).toBeNull());
    expect(master().checked).toBe(false);
  });

  it('turns on after the user confirms, and turns off without asking', async () => {
    const master = renderView();
    fireEvent.click(master());
    fireEvent.click(await screen.findByRole('button', { name: /enable anyway/i }));
    await waitFor(() => expect(master().checked).toBe(true));
    fireEvent.click(master());
    expect(master().checked).toBe(false);
    expect(screen.queryByText(/significant amount of flood traffic/)).toBeNull();
  });
});
