/**
 * @vitest-environment jsdom
 *
 * Regression (#6365 review): DashboardPage's old onSaveSource cleared the
 * saved-overlap warnings at the start of every Save. `useSourceForm.submit`
 * must do the same, or a second Save that FAILS still shows the MQTT-overlap
 * warning from the first, successful one.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import type { ReactNode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useSourceForm } from '../useSourceForm';
import type { MqttOverlapWarning } from '../../../utils/mqttOverlap';

const WARNING: MqttOverlapWarning = {
  kind: 'shared_broker',
  severity: 'warning',
  sources: [{ id: 'new', name: 'Station G2' }, { id: 'other', name: 'Other' }],
};

vi.mock('../../../hooks/useMqttOverlapWarnings', () => ({
  refreshMqttOverlapWarnings: vi.fn(async () => [WARNING]),
}));

function respond(status: number, body: unknown) {
  global.fetch = vi.fn().mockResolvedValue({
    ok: status < 400,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => body,
    text: async () => JSON.stringify(body),
  }) as unknown as typeof fetch;
}

describe('useSourceForm.submit resets the saved overlap warnings', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('a failing second Save shows no stale warning from the first', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useSourceForm([]), { wrapper });
    act(() => {
      result.current.startAdd();
      result.current.set('formType', 'meshtastic_tcp');
      result.current.set('formName', 'Station G2');
      result.current.set('formHost', '192.168.1.40');
    });

    respond(201, { id: 'new', name: 'Station G2', type: 'meshtastic_tcp', enabled: true });
    await act(async () => {
      const saved = await result.current.submit();
      expect(saved).toMatchObject({ id: 'new' });
      await result.current.checkOverlap('new');
    });
    expect(result.current.formSavedWarnings).toHaveLength(1);

    respond(400, { success: false, error: 'Host unreachable', code: 'INVALID_INPUT' });
    await act(async () => {
      expect(await result.current.submit()).toBeNull();
    });
    expect(result.current.formError).toBe('Host unreachable');
    expect(result.current.formSavedWarnings).toEqual([]);
  });
});
