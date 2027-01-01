/**
 * @vitest-environment jsdom
 *
 * Regression tests for #2914: per-source `tracerouteIntervalMinutes` was being
 * shadowed by the global prop, so after a save + reload the checkbox snapped
 * back to "off" even while the per-source scheduler kept running.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';
import AutoTracerouteSection from './AutoTracerouteSection';
import { SourceProvider } from '../contexts/SourceContext';

const mockCsrfFetch = vi.fn();
vi.mock('../hooks/useCsrfFetch', () => ({
  useCsrfFetch: () => mockCsrfFetch,
}));

const mockShowToast = vi.fn();
vi.mock('./ToastContainer', () => ({
  useToast: () => ({ showToast: mockShowToast }),
  ToastContainer: () => null,
}));

const mockUseSaveBar = vi.fn();
vi.mock('../hooks/useSaveBar', () => ({
  useSaveBar: (opts: any) => mockUseSaveBar(opts),
}));

describe('AutoTracerouteSection — per-source interval reload (#2914)', () => {
  const defaultFilterResponse = {
    enabled: false,
    nodeNums: [],
    filterChannels: [],
    filterRoles: [],
    filterHwModels: [],
    filterNameRegex: '.*',
    filterNodesEnabled: true,
    filterChannelsEnabled: true,
    filterRolesEnabled: true,
    filterHwModelsEnabled: true,
    filterRegexEnabled: true,
    filterLastHeardEnabled: true,
    filterLastHeardHours: 168,
    filterHopsEnabled: false,
    filterHopsMin: 0,
    filterHopsMax: 10,
    expirationHours: 24,
    sortByHops: false,
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function mockApi(opts: { tracerouteIntervalMinutes?: string | undefined }) {
    mockCsrfFetch.mockImplementation((url: string) => {
      if (url.includes('/api/settings/traceroute-nodes')) {
        return Promise.resolve({ ok: true, json: async () => defaultFilterResponse });
      }
      if (url.includes('/api/settings/traceroute-log')) {
        return Promise.resolve({ ok: true, json: async () => ({ log: [] }) });
      }
      if (url.includes('/api/settings')) {
        const body: Record<string, unknown> = {
          tracerouteScheduleEnabled: 'false',
          tracerouteScheduleStart: '00:00',
          tracerouteScheduleEnd: '00:00',
        };
        if (opts.tracerouteIntervalMinutes !== undefined) {
          body.tracerouteIntervalMinutes = opts.tracerouteIntervalMinutes;
        }
        return Promise.resolve({ ok: true, json: async () => body });
      }
      if (url.includes('/api/nodes')) {
        return Promise.resolve({ ok: true, json: async () => [] });
      }
      return Promise.resolve({ ok: false, status: 404, json: async () => ({}) });
    });
  }

  it('uses per-source tracerouteIntervalMinutes even when the prop is 0', async () => {
    // Server stored `15` per-source, but the global GET that powers the prop
    // returns nothing → parent passes 0. UI must still hydrate from per-source.
    mockApi({ tracerouteIntervalMinutes: '15' });

    const onIntervalChange = vi.fn();
    render(
      <SourceProvider sourceId="src-1" sourceName="Source 1">
        <AutoTracerouteSection
          intervalMinutes={0}
          baseUrl=""
          onIntervalChange={onIntervalChange}
        />
      </SourceProvider>
    );

    const intervalInput = await screen.findByDisplayValue('15');
    expect((intervalInput as HTMLInputElement).id).toBe('tracerouteInterval');

    // The master "enable" checkbox is the first checkbox in the section header.
    const checkboxes = screen.getAllByRole('checkbox');
    expect((checkboxes[0] as HTMLInputElement).checked).toBe(true);

    // No spurious "unsaved changes" — baseline matches the per-source value.
    await waitFor(() => {
      expect(mockUseSaveBar).toHaveBeenCalled();
    });
    const lastCall = mockUseSaveBar.mock.calls[mockUseSaveBar.mock.calls.length - 1][0];
    expect(lastCall.hasChanges).toBe(false);
  });

  it('falls back to the prop when per-source value is missing', async () => {
    mockApi({ tracerouteIntervalMinutes: undefined });

    render(
      <SourceProvider sourceId="src-1" sourceName="Source 1">
        <AutoTracerouteSection
          intervalMinutes={20}
          baseUrl=""
          onIntervalChange={vi.fn()}
        />
      </SourceProvider>
    );

    const intervalInput = await screen.findByDisplayValue('20');
    expect((intervalInput as HTMLInputElement).id).toBe('tracerouteInterval');

    const checkboxes = screen.getAllByRole('checkbox');
    expect((checkboxes[0] as HTMLInputElement).checked).toBe(true);
  });
});

/**
 * Per-filter combine modes and the channel picker (#5230).
 *
 * The feature exists for operators who run one preset per channel and want to
 * scope auto-traceroute to one of them. Two things make that workable and both
 * are easy to regress: the mode really persists as 'and', and the picker shows
 * channel NAMES — `nodes.channel` mixes device slots (0-7) with Channel
 * Database ids (>= 100), so a picker rendering "Ch 102" is unusable for exactly
 * the workflow this serves.
 */
describe('AutoTracerouteSection — filter combine modes (#5230)', () => {
  const filterResponse = (over: Record<string, unknown> = {}) => ({
    enabled: true,
    nodeNums: [],
    filterChannels: [],
    filterRoles: [],
    filterHwModels: [],
    filterNameRegex: '.*',
    filterNodesEnabled: true,
    filterChannelsEnabled: true,
    filterRolesEnabled: true,
    filterHwModelsEnabled: true,
    filterRegexEnabled: true,
    filterLastHeardEnabled: false,
    filterLastHeardHours: 168,
    filterHopsEnabled: false,
    filterHopsMin: 0,
    filterHopsMax: 10,
    expirationHours: 24,
    sortByHops: false,
    ...over,
  });

  const NODES = [
    { nodeNum: 1, nodeId: '!00000001', longName: 'A', channel: 163, hopsAway: 1 },
    { nodeNum: 2, nodeId: '!00000002', longName: 'B', channel: 102, hopsAway: 1 },
    { nodeNum: 3, nodeId: '!00000003', longName: 'C', hopsAway: 1 }, // no channel
    { nodeNum: 4, nodeId: '!00000004', longName: 'D', channel: 0, hopsAway: 1 },
  ];

  function mockApi(over: Record<string, unknown> = {}) {
    mockCsrfFetch.mockImplementation((url: string, init?: { method?: string }) => {
      if (url.includes('/api/settings/traceroute-nodes')) {
        if (init?.method === 'POST') {
          return Promise.resolve({ ok: true, json: async () => ({ success: true }) });
        }
        return Promise.resolve({ ok: true, json: async () => filterResponse(over) });
      }
      if (url.includes('/api/settings/traceroute-log')) {
        return Promise.resolve({ ok: true, json: async () => ({ log: [] }) });
      }
      if (url.includes('/api/channel-database')) {
        // The real endpoint always returns the { success, count, data } envelope.
        return Promise.resolve({ ok: true, json: async () => ({ success: true, count: 2, data: [{ id: 63, name: 'LongTurbo' }, { id: 2, name: 'LongFast' }] }) });
      }
      if (url.includes('/api/channels')) {
        return Promise.resolve({ ok: true, json: async () => [{ id: 0, name: '', displayName: 'NarrowFast' }] });
      }
      if (url.includes('/api/settings')) {
        return Promise.resolve({ ok: true, json: async () => ({ tracerouteScheduleEnabled: 'false' }) });
      }
      if (url.includes('/api/nodes')) {
        return Promise.resolve({ ok: true, json: async () => NODES });
      }
      return Promise.resolve({ ok: false, status: 404, json: async () => ({}) });
    });
  }

  const renderSection = () => render(
    <SourceProvider sourceId="src-1" sourceName="Source 1">
      <AutoTracerouteSection intervalMinutes={15} baseUrl="" onIntervalChange={vi.fn()} />
    </SourceProvider>
  );

  /** The filter sections start collapsed; the picker only mounts when open. */
  async function expandChannels() {
    const header = await screen.findByText('automation.auto_traceroute.filter_by_channel');
    fireEvent.click(header);
  }

  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it('defaults every filter to OR, preserving pre-#5230 behaviour', async () => {
    mockApi();
    renderSection();

    const group = await screen.findByTestId('traceroute-mode-channels');
    const [or, and] = Array.from(group.querySelectorAll('button'));
    expect(or.getAttribute('aria-pressed')).toBe('true');
    expect(and.getAttribute('aria-pressed')).toBe('false');
  });

  it('hydrates a stored and mode', async () => {
    mockApi({ filterChannelsMode: 'and' });
    renderSection();

    const group = await screen.findByTestId('traceroute-mode-channels');
    const and = Array.from(group.querySelectorAll('button'))[1];
    await waitFor(() => expect(and.getAttribute('aria-pressed')).toBe('true'));
  });

  it('reads an unrecognised stored mode as OR rather than failing', async () => {
    // Mirrors the server-side parse. A junk value must not leave the toggle in
    // a third state the user cannot reason about.
    mockApi({ filterChannelsMode: 'AND' });
    renderSection();

    const group = await screen.findByTestId('traceroute-mode-channels');
    const [or] = Array.from(group.querySelectorAll('button'));
    await waitFor(() => expect(or.getAttribute('aria-pressed')).toBe('true'));
  });

  it('gives every one of the five filters its own mode toggle', async () => {
    mockApi();
    renderSection();
    for (const id of ['nodes', 'channels', 'roles', 'hwmodels', 'regex']) {
      expect(await screen.findByTestId(`traceroute-mode-${id}`)).toBeTruthy();
    }
  });

  it('names channels instead of printing raw ids', async () => {
    // 163 = CHANNEL_DB_OFFSET + 63 → "LongTurbo"; 102 → "LongFast". Without the
    // lookup these render as "Ch 163"/"Ch 102", which is the id space leaking
    // into the UI.
    mockApi();
    const { container } = renderSection();
    await expandChannels();

    await waitFor(() => expect(container.textContent).toContain('LongTurbo'));
    expect(container.textContent).toContain('LongFast');
    expect(container.textContent).not.toContain('Ch 163');
    // An unnamed primary shows its modem preset (#7024).
    expect(container.textContent).toContain('NarrowFast');
  });

  it('warns how many nodes an AND channel scope excludes', async () => {
    // One of the three fixture nodes has no channel. Under AND it silently
    // drops out of the pool; the count makes that visible.
    mockApi({ filterChannelsMode: 'and', filterChannels: [163] });
    renderSection();
    await expandChannels();

    // `t()` echoes the key in this harness, so the interpolated count is not
    // visible here — what is worth pinning is the condition that renders it.
    expect(await screen.findByTestId('traceroute-channel-unknown-warning')).toBeTruthy();
  });

  it('shows no exclusion warning when every node has a known channel', async () => {
    // Guards the `nodesWithoutChannel > 0` half of the condition: a warning that
    // always shows under AND would train users to ignore it.
    mockCsrfFetch.mockImplementation((url: string, init?: { method?: string }) => {
      if (url.includes('/api/settings/traceroute-nodes')) {
        if (init?.method === 'POST') return Promise.resolve({ ok: true, json: async () => ({ success: true }) });
        return Promise.resolve({ ok: true, json: async () => filterResponse({ filterChannelsMode: 'and', filterChannels: [163] }) });
      }
      if (url.includes('/api/settings/traceroute-log')) return Promise.resolve({ ok: true, json: async () => ({ log: [] }) });
      if (url.includes('/api/channel-database')) return Promise.resolve({ ok: true, json: async () => ({ success: true, count: 1, data: [{ id: 63, name: 'LongTurbo' }] }) });
      if (url.includes('/api/channels')) return Promise.resolve({ ok: true, json: async () => [] });
      if (url.includes('/api/settings')) return Promise.resolve({ ok: true, json: async () => ({ tracerouteScheduleEnabled: 'false' }) });
      if (url.includes('/api/nodes')) {
        return Promise.resolve({ ok: true, json: async () => NODES.filter(n => n.channel !== undefined) });
      }
      return Promise.resolve({ ok: false, status: 404, json: async () => ({}) });
    });
    renderSection();
    await expandChannels();

    await screen.findByTestId('traceroute-mode-channels');
    expect(screen.queryByTestId('traceroute-channel-unknown-warning')).toBeNull();
  });

  it('does not let the default .* regex neutralise the other OR filters', async () => {
    // `filterRegexEnabled` defaults true and the pattern defaults to `.*`. The
    // old preview counted that as a match-all OR member, so every other OR
    // filter was swallowed: picking a channel showed the WHOLE mesh as matching
    // while the scheduler traced only that channel. The backend never treats
    // `.*` as an active filter — the preview must agree, or users tune against
    // a number that is not what will happen.
    mockApi({ filterChannels: [163], filterNameRegex: '.*', filterRegexEnabled: true });
    renderSection();

    // Node 1 is on channel 163; nodes 2 and 3 are not.
    expect(await screen.findByTestId('traceroute-match-1')).toBeTruthy();
    await waitFor(() => {
      expect(screen.queryByTestId('traceroute-match-2')).toBeNull();
      expect(screen.queryByTestId('traceroute-match-3')).toBeNull();
    });
  });

  it('still applies a real regex pattern in the union', async () => {
    // The counterpart: a non-default pattern IS an active filter, so it widens
    // the OR group as before.
    mockApi({ filterChannels: [163], filterNameRegex: '^B$', filterRegexEnabled: true });
    renderSection();

    expect(await screen.findByTestId('traceroute-match-1')).toBeTruthy();
    expect(await screen.findByTestId('traceroute-match-2')).toBeTruthy();
    await waitFor(() => expect(screen.queryByTestId('traceroute-match-3')).toBeNull());
  });

  it('shows no exclusion warning while the channel filter is OR', async () => {
    mockApi({ filterChannels: [163] });
    renderSection();
    await expandChannels();

    await screen.findByTestId('traceroute-mode-channels');
    expect(screen.queryByTestId('traceroute-channel-unknown-warning')).toBeNull();
  });
});

/**
 * Event-driven mode (#6740): a per-source toggle plus a clamped cooldown,
 * saved through /api/settings next to the schedule window.
 */
describe('AutoTracerouteSection — event-driven mode (#6740)', () => {
  const posts: Array<Record<string, unknown>> = [];

  function mockApi(settings: Record<string, string>) {
    mockCsrfFetch.mockImplementation((url: string, init?: { method?: string; body?: string }) => {
      if (url.includes('/api/settings/traceroute-nodes')) {
        if (init?.method === 'POST') return Promise.resolve({ ok: true, json: async () => ({ success: true }) });
        return Promise.resolve({ ok: true, json: async () => ({ enabled: false, nodeNums: [], expirationHours: 24 }) });
      }
      if (url.includes('/api/settings/traceroute-log')) {
        return Promise.resolve({ ok: true, json: async () => ({
          log: [{ id: 1, timestamp: 0, toNodeNum: 5, toNodeName: 'Five', success: true, reason: 'queued: hops 2→4' }],
        }) });
      }
      if (url.includes('/api/settings')) {
        if (init?.method === 'POST') {
          posts.push(JSON.parse(init.body ?? '{}'));
          return Promise.resolve({ ok: true, json: async () => ({ success: true }) });
        }
        return Promise.resolve({ ok: true, json: async () => ({ tracerouteIntervalMinutes: '15', ...settings }) });
      }
      if (url.includes('/api/nodes')) return Promise.resolve({ ok: true, json: async () => [] });
      return Promise.resolve({ ok: false, status: 404, json: async () => ({}) });
    });
  }

  const renderSection = () => render(
    <SourceProvider sourceId="src-1" sourceName="Source 1">
      <AutoTracerouteSection intervalMinutes={15} baseUrl="" onIntervalChange={vi.fn()} />
    </SourceProvider>
  );

  const toggle = () => document.getElementById('tracerouteEventDrivenEnabled') as HTMLInputElement | null;
  const cooldown = () => document.getElementById('tracerouteEventDrivenCooldownHours') as HTMLInputElement | null;
  const latestSaveBar = () => mockUseSaveBar.mock.calls[mockUseSaveBar.mock.calls.length - 1][0];

  beforeEach(() => {
    vi.clearAllMocks();
    posts.length = 0;
  });
  afterEach(() => vi.restoreAllMocks());

  it('is off by default and hides the cooldown', async () => {
    mockApi({});
    renderSection();
    await waitFor(() => expect(toggle()).not.toBeNull());
    expect(toggle()!.checked).toBe(false);
    expect(cooldown()).toBeNull();
  });

  it('hydrates a stored setting and clamps a stored cooldown', async () => {
    mockApi({ tracerouteEventDrivenEnabled: 'true', tracerouteEventDrivenCooldownHours: '99' });
    renderSection();
    await waitFor(() => expect(toggle()?.checked).toBe(true));
    expect(cooldown()!.value).toBe('24');
  });

  it('saves the toggle and cooldown with the schedule settings', async () => {
    mockApi({});
    renderSection();
    await waitFor(() => expect(toggle()).not.toBeNull());
    await waitFor(() => expect(latestSaveBar().hasChanges).toBe(false));

    fireEvent.click(toggle()!);
    await waitFor(() => expect(latestSaveBar().hasChanges).toBe(true));
    await latestSaveBar().onSave();

    const body = posts.find((p) => 'tracerouteEventDrivenEnabled' in p);
    expect(body).toMatchObject({
      tracerouteEventDrivenEnabled: 'true',
      tracerouteEventDrivenCooldownHours: '3',
    });
  });

  it('shows why each logged node was picked', async () => {
    mockApi({});
    renderSection();
    expect(await screen.findByText('automation.auto_traceroute.reason_hops')).toBeTruthy();
  });
});

describe('AutoTracerouteSection — daily limit, expiry 0 and send counters (#4959)', () => {
  const posts: Array<{ url: string; body: Record<string, unknown> }> = [];

  beforeEach(() => {
    vi.clearAllMocks();
    posts.length = 0;
    mockCsrfFetch.mockImplementation((url: string, init?: { method?: string; body?: string }) => {
      const reply = (body: unknown) => Promise.resolve({ ok: true, json: async () => body });
      if (init?.method === 'POST') {
        posts.push({ url, body: JSON.parse(init.body ?? '{}') });
        return reply({ success: true });
      }
      if (url.includes('/traceroute-nodes')) return reply({ enabled: false, nodeNums: [], expirationHours: 0 });
      if (url.includes('/traceroute-log')) return reply({ log: [] });
      if (url.includes('/traceroute-stats')) {
        return reply({ success: true, data: { sent24h: 5, dailyCap: 48, sent30d: 9, answered30d: 4, unanswered30d: 5 } });
      }
      if (url.includes('/api/settings')) return reply({ tracerouteIntervalMinutes: '15' });
      return reply([]);
    });
    render(
      <SourceProvider sourceId="src-1" sourceName="Source 1">
        <AutoTracerouteSection intervalMinutes={15} baseUrl="" onIntervalChange={vi.fn()} />
      </SourceProvider>,
    );
  });

  it('keeps a saved expiry of 0, warns, shows the counters and saves the limit', async () => {
    expect(await screen.findByTestId('traceroute-expiry-warning')).toBeTruthy();
    expect(await screen.findByTestId('traceroute-send-stats')).toBeTruthy();
    const cap = document.getElementById('tracerouteDailyCap') as HTMLInputElement;
    expect(cap.value).toBe('48');

    fireEvent.change(cap, { target: { value: '96' } });
    await waitFor(() => expect(mockUseSaveBar.mock.calls.at(-1)?.[0].hasChanges).toBe(true));
    await act(async () => { await mockUseSaveBar.mock.calls.at(-1)?.[0].onSave(); });

    expect(posts.find((p) => p.body.tracerouteDailyCap !== undefined)?.body.tracerouteDailyCap).toBe('96');
    expect(posts.find((p) => p.url.includes('/traceroute-nodes'))?.body.expirationHours).toBe(0);
  });
});

describe('AutoTracerouteSection — confirm before enabling (mesh impact)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCsrfFetch.mockImplementation((url: string) => {
      if (url.includes('/api/settings/traceroute-nodes')) {
        return Promise.resolve({ ok: true, json: async () => ({ enabled: false, nodeNums: [] }) });
      }
      if (url.includes('/api/settings/traceroute-log')) {
        return Promise.resolve({ ok: true, json: async () => ({ log: [] }) });
      }
      if (url.includes('/api/settings')) {
        return Promise.resolve({ ok: true, json: async () => ({ tracerouteIntervalMinutes: '0' }) });
      }
      return Promise.resolve({ ok: false, status: 404, json: async () => ({}) });
    });
  });

  function renderOff() {
    render(
      <SourceProvider sourceId="src-1" sourceName="Source 1">
        <AutoTracerouteSection intervalMinutes={0} baseUrl="" onIntervalChange={vi.fn()} />
      </SourceProvider>,
    );
    return () => screen.getAllByRole('checkbox')[0] as HTMLInputElement;
  }

  it('asks before turning on, and stays off on cancel', async () => {
    const master = renderOff();
    await waitFor(() => expect(master().checked).toBe(false));
    fireEvent.click(master());
    expect(await screen.findByText(/flood_confirm\.impact|significant amount of flood traffic/)).toBeInTheDocument();
    expect(master().checked).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: /cancel/i }));
    await waitFor(() => expect(screen.queryByText(/flood_confirm\.impact|significant amount of flood traffic/)).toBeNull());
    expect(master().checked).toBe(false);
  });

  it('turns on after the user confirms', async () => {
    const master = renderOff();
    await waitFor(() => expect(master().checked).toBe(false));
    fireEvent.click(master());
    fireEvent.click(await screen.findByRole('button', { name: /flood_confirm\.confirm|enable anyway/i }));
    await waitFor(() => expect(master().checked).toBe(true));
  });

  it('turns off without asking', async () => {
    const master = renderOff();
    await waitFor(() => expect(master().checked).toBe(false));
    fireEvent.click(master());
    fireEvent.click(await screen.findByRole('button', { name: /flood_confirm\.confirm|enable anyway/i }));
    await waitFor(() => expect(master().checked).toBe(true));
    fireEvent.click(master());
    expect(master().checked).toBe(false);
    expect(screen.queryByText(/flood_confirm\.impact|significant amount of flood traffic/)).toBeNull();
  });
});


describe('AutoTracerouteSection — per-node channel (#6954)', () => {
  const posts: Array<{ url: string; body: Record<string, unknown> }> = [];
  const latestSaveBar = () => mockUseSaveBar.mock.calls[mockUseSaveBar.mock.calls.length - 1][0];

  beforeEach(() => {
    vi.clearAllMocks();
    posts.length = 0;
    mockCsrfFetch.mockImplementation((url: string, init?: { method?: string; body?: string }) => {
      const reply = (body: unknown) => Promise.resolve({ ok: true, json: async () => body });
      if (init?.method === 'POST') {
        posts.push({ url, body: JSON.parse(init.body ?? '{}') });
        return reply({ success: true });
      }
      if (url.includes('/traceroute-nodes')) return reply({ enabled: true, nodeNums: [5], nodeChannels: { 5: 2 }, expirationHours: 24 });
      if (url.includes('/traceroute-log')) {
        return reply({ log: [{ id: 1, timestamp: 0, toNodeNum: 5, toNodeName: 'Five', success: true, reason: 'scheduled', channel: 2 }] });
      }
      if (url.includes('/api/channels')) return reply([{ id: 0, name: '', role: 1 }, { id: 2, name: 'Infra', role: 2 }, { id: 3, name: 'Off', role: 0 }]);
      if (url.includes('/api/nodes')) return reply([{ nodeNum: 5, longName: 'Five' }, { nodeNum: 6, longName: 'Six' }]);
      if (url.includes('/api/settings')) return reply({ tracerouteIntervalMinutes: '15' });
      return reply([]);
    });
    render(
      <SourceProvider sourceId="src-1" sourceName="Source 1">
        <AutoTracerouteSection intervalMinutes={15} baseUrl="" onIntervalChange={vi.fn()} />
      </SourceProvider>
    );
  });
  afterEach(() => vi.restoreAllMocks());

  it('offers enabled slots for selected nodes and saves the choice', async () => {
    fireEvent.click(await screen.findByText('automation.auto_traceroute.specific_nodes'));
    const select = await screen.findByTestId('node-channel-5') as HTMLSelectElement;
    await waitFor(() => expect([...select.options].map((o) => o.value)).toEqual(['', '0', '2']));
    expect(select.value).toBe('2');
    expect(screen.queryByTestId('node-channel-6')).toBeNull();
    await waitFor(() => expect(latestSaveBar().hasChanges).toBe(false));

    fireEvent.change(select, { target: { value: '0' } });
    await waitFor(() => expect(latestSaveBar().hasChanges).toBe(true));
    await latestSaveBar().onSave();
    expect(posts.find((p) => p.url.includes('/traceroute-nodes'))?.body).toMatchObject({ nodeNums: [5], nodeChannels: { 5: 0 } });
  });
});
