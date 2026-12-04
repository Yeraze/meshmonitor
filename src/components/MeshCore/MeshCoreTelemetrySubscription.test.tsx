/**
 * @vitest-environment jsdom
 *
 * MeshCore telemetry subscription panel (#6695).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MeshCoreTelemetrySubscription } from './MeshCoreTelemetrySubscription';

const { csrfFetchMock, hasPermissionMock } = vi.hoisted(() => ({
  csrfFetchMock: vi.fn(),
  hasPermissionMock: vi.fn(),
}));

vi.mock('react-i18next', async () => {
  const { createReactI18nextMock } = await import('../../test/mockI18n');
  return createReactI18nextMock();
});
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ hasPermission: hasPermissionMock }) }));
vi.mock('../../hooks/useCsrfFetch', () => ({ useCsrfFetch: () => csrfFetchMock }));

const PK = 'a'.repeat(64);
const BASE = {
  enabled: false, voltageDelta: 0.1, temperatureDelta: 1, active: false, expiresAt: null, scope: null,
  lastPushAt: null, cooldownUntil: null, lastError: null, enabledCount: 0, maxPerSource: 10,
};
const reply = (data: Record<string, unknown>) => Promise.resolve({ ok: true, json: async () => ({ success: true, data }) });

const renderPanel = () => render(<MeshCoreTelemetrySubscription baseUrl="" sourceId="s1" publicKey={PK} />);

describe('MeshCoreTelemetrySubscription', () => {
  beforeEach(() => {
    hasPermissionMock.mockReset().mockReturnValue(true);
    csrfFetchMock.mockReset();
  });

  it('turns the subscription on with a PATCH and shows the server state', async () => {
    csrfFetchMock
      .mockImplementationOnce(() => reply(BASE))
      .mockImplementationOnce(() => reply({ ...BASE, enabled: true, enabledCount: 1 }));
    renderPanel();
    const box = await screen.findByRole('checkbox');
    fireEvent.click(box);
    await waitFor(() => expect(screen.getByText('Waiting to subscribe')).toBeInTheDocument());
    const [, opts] = csrfFetchMock.mock.calls[1];
    expect(opts.method).toBe('PATCH');
    expect(JSON.parse(opts.body)).toEqual({ enabled: true });
  });

  it('shows the active scope, the floor warning, and the error text', async () => {
    csrfFetchMock.mockImplementationOnce(() => reply({
      ...BASE, enabled: true, active: true, expiresAt: Date.now() + 3_000_000, scope: 'de-by',
      voltageDelta: 0.05, lastError: 'guest_role',
    }));
    renderPanel();
    expect(await screen.findByText(/scope de-by/)).toBeInTheDocument();
    expect(screen.getByText(/Small minimums mean more pushes/)).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(/only grants guest access/);
  });

  it('blocks enabling at the per-source cap and for read-only users', async () => {
    csrfFetchMock.mockImplementationOnce(() => reply({ ...BASE, enabledCount: 10 }));
    const { unmount } = renderPanel();
    expect(await screen.findByRole('checkbox')).toBeDisabled();
    expect(screen.getByText(/already has 10 subscriptions/)).toBeInTheDocument();
    unmount();

    hasPermissionMock.mockReturnValue(false);
    csrfFetchMock.mockImplementationOnce(() => reply(BASE));
    renderPanel();
    expect(await screen.findByRole('checkbox')).toBeDisabled();
  });
});
