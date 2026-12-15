/**
 * @vitest-environment jsdom
 *
 * Panel order on the Unified Telemetry graphs (#6829): the saved order is read
 * from the per-user preference store, the Move buttons save it there, and an
 * anonymous viewer gets the default order with no controls.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import UnifiedTelemetryGraphs from './UnifiedTelemetryGraphs';

let mockAuth: { authStatus: { authenticated: boolean; user: { username: string } | null } };
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => mockAuth }));
vi.mock('../CombinedTelemetryChart/CombinedTelemetryChart', () => ({
  default: ({ series }: { series: { subjectKey: string; type: string } }) => (
    <div data-testid="chart">{`${series.subjectKey}|${series.type}`}</div>
  ),
}));

const line = { sourceId: 'src1', sourceName: 'Roof', unit: null, favorited: true, canEditFavorite: true, points: [] };
const mk = (subjectKey: string, type: string, category: string) => ({
  subjectKey, nodeName: subjectKey, type, favoriteType: type, category, observerRelative: false, lines: [line],
});
const A = mk('!a', 'temperature', 'environment');
const B = mk('!b', 'temperature', 'environment');
const C = mk('!c', 'humidity', 'environment');
const P = mk('!a', 'batteryLevel', 'power');

type Call = { url: string; method: string; body: unknown };

function mockApi(series: unknown[], prefs: Record<string, unknown>) {
  const calls: Call[] = [];
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const sent = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body: sent });
    // Keep what was saved, so the refetch after a write reads it back.
    if (method === 'PUT' && url.includes('/api/user/preferences/')) {
      prefs[decodeURIComponent(url.split('/api/user/preferences/')[1])] = sent.value;
    }
    const body = (() => {
      if (url.includes('/api/unified/telemetry/series')) return { success: true, data: { series } };
      if (url.includes('/api/user/preferences')) return method === 'PUT' ? { success: true } : { success: true, data: { preferences: prefs } };
      if (url.includes('/api/csrf-token')) return { csrfToken: 't' };
      return {};
    })();
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return calls;
}

function renderGraphs() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <UnifiedTelemetryGraphs header={null} temperatureUnit="C" timeFormat="24" />
    </QueryClientProvider>,
  );
}

const panelKeys = (root: HTMLElement = document.body) =>
  within(root).getAllByTestId('telemetry-panel').map((el) => el.getAttribute('data-panel-key'));
const sectionNames = () => screen.getAllByRole('region').map((el) => el.getAttribute('aria-label'));

const signedIn = () => {
  mockAuth = { authStatus: { authenticated: true, user: { username: 'alice' } } };
};

beforeEach(() => {
  localStorage.clear();
  signedIn();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('Unified Telemetry panel order (#6829)', () => {
  it('applies the saved order, ignores gone keys and puts new panels last', async () => {
    mockApi([A, B, C, P], {
      'telemetry.panelOrder': { sections: ['environment', 'power'], panels: ['!c|humidity', '!gone|voltage', '!a|temperature'] },
    });
    renderGraphs();
    await waitFor(() => expect(panelKeys()).toEqual(['!c|humidity', '!a|temperature', '!b|temperature', '!a|batteryLevel']));
    expect(sectionNames()[0]).toMatch(/environment/i);
  });

  it('Move down saves the new order through the preferences API', async () => {
    const calls = mockApi([A, B, C], {});
    renderGraphs();
    await waitFor(() => expect(panelKeys()).toEqual(['!a|temperature', '!b|temperature', '!c|humidity']));
    const first = screen.getAllByTestId('telemetry-panel')[0];
    fireEvent.click(within(first).getByRole('button', { name: /panel_down/ }));
    await waitFor(() => expect(panelKeys()).toEqual(['!b|temperature', '!a|temperature', '!c|humidity']));
    const put = calls.find((c) => c.method === 'PUT');
    expect(put?.url).toContain('/api/user/preferences/telemetry.panelOrder');
    expect(put?.body).toEqual({ value: { sections: [], panels: ['!b|temperature', '!a|temperature', '!c|humidity'] } });
  });

  it('Move up on the first panel and Move down on the last are disabled', async () => {
    mockApi([A, B], {});
    renderGraphs();
    await waitFor(() => expect(panelKeys()).toHaveLength(2));
    const [first, last] = screen.getAllByTestId('telemetry-panel');
    expect(within(first).getByRole('button', { name: /panel_up/ })).toBeDisabled();
    expect(within(last).getByRole('button', { name: /panel_down/ })).toBeDisabled();
  });

  it('moves a whole section', async () => {
    const calls = mockApi([A, P], {});
    renderGraphs();
    // Default order: power before environment.
    await waitFor(() => expect(panelKeys()).toEqual(['!a|batteryLevel', '!a|temperature']));
    fireEvent.click(screen.getAllByRole('button', { name: /section_up/ }).find((b) => !(b as HTMLButtonElement).disabled)!);
    await waitFor(() => expect(panelKeys()).toEqual(['!a|temperature', '!a|batteryLevel']));
    expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ value: { sections: ['environment', 'power'], panels: [] } });
  });

  it('anonymous viewers get the default order, no controls and no preference calls', async () => {
    mockAuth = { authStatus: { authenticated: false, user: null } };
    const calls = mockApi([A, B], { 'telemetry.panelOrder': { sections: [], panels: ['!b|temperature'] } });
    renderGraphs();
    await waitFor(() => expect(panelKeys()).toEqual(['!a|temperature', '!b|temperature']));
    expect(screen.queryByRole('button', { name: /panel_up|panel_down|section_up/ })).toBeNull();
    expect(calls.some((c) => c.url.includes('/api/user/preferences'))).toBe(false);
  });
});
