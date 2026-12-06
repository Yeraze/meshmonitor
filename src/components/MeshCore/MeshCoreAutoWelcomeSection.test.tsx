/**
 * @vitest-environment jsdom
 *
 * MeshCore Auto Welcome section: channel tick boxes by name (#6739) and the
 * pre-welcome flood advert settings (#6738).
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';

vi.mock('react-i18next', async () => {
  const { createReactI18nextMock } = await import('../../test/mockI18n');
  return createReactI18nextMock();
});
vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ hasPermission: () => true }),
}));
const showToast = vi.fn();
vi.mock('../ToastContainer', () => ({ useToast: () => ({ showToast }) }));

const saveBar = vi.hoisted(() => ({ last: {} as Record<string, { hasChanges: boolean; onSave: () => Promise<void> }> }));
vi.mock('../../hooks/useSaveBar', () => ({
  useSaveBar: (opts: { id: string; hasChanges: boolean; onSave: () => Promise<void> }) => {
    saveBar.last[opts.id] = opts;
  },
}));

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock('../../hooks/useCsrfFetch', () => ({ useCsrfFetch: () => fetchMock }));

import { MeshCoreAutoWelcomeSection } from './MeshCoreAutoWelcomeSection';

const URL = '/api/sources/src-1/meshcore/automation/auto-welcome';
const CHANNELS_URL = '/api/channels/all?sourceId=src-1';

const reply = (body: unknown, status = 200) =>
  Promise.resolve({ ok: status < 400, status, json: async () => body });

const BASE_SETTINGS = {
  enabled: true,
  message: 'Welcome {NAME} to the mesh!',
  target: 'channel',
  channelNames: ['#local'],
  waitForName: true,
  maxHops: 3,
  delaySeconds: 10,
  maxPerHour: 6,
  advertBeforeWelcome: true,
  advertWaitSeconds: 60,
};

function routeFetch(settings: Record<string, unknown> = {}) {
  fetchMock.mockImplementation((url: string, init?: { method?: string; body?: string }) => {
    if (url === URL && (!init || !init.method)) {
      return reply({ success: true, data: { settings: { ...BASE_SETTINGS, ...settings } } });
    }
    if (url === URL && init?.method === 'POST') {
      return reply({ success: true, data: { settings: JSON.parse(init.body ?? '{}') } });
    }
    if (url === CHANNELS_URL) {
      return reply([
        { id: 0, name: 'Public' },
        { id: 1, name: '' },
        { id: 2, name: '#local' },
        { id: 9, name: 'Other source key', readOnly: true },
      ]);
    }
    return reply({}, 404);
  });
}

const postedBody = () => {
  const call = fetchMock.mock.calls.find(([u, init]) => u === URL && init?.method === 'POST');
  return JSON.parse(call?.[1]?.body ?? '{}');
};

describe('MeshCoreAutoWelcomeSection', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    saveBar.last = {};
  });

  it('lists one tick box per named channel and ticks the saved names', async () => {
    routeFetch();
    render(<MeshCoreAutoWelcomeSection baseUrl="" sourceId="src-1" />);
    const local = await screen.findByLabelText('2 · #local');
    const pub = screen.getByLabelText('0 · Public');
    expect((local as HTMLInputElement).checked).toBe(true);
    expect((pub as HTMLInputElement).checked).toBe(false);
    // Empty slots and read-only (no slot here) channels are hidden.
    expect(screen.queryByLabelText(/^1 · /)).toBeNull();
    expect(screen.queryByText(/Other source key/)).toBeNull();
    // The old index field is gone.
    expect(document.getElementById('mcWelcomeChannelIdx')).toBeNull();
  });

  it('saves the ticked channel names (several allowed)', async () => {
    routeFetch();
    render(<MeshCoreAutoWelcomeSection baseUrl="" sourceId="src-1" />);
    fireEvent.click(await screen.findByLabelText('0 · Public'));
    await waitFor(() => expect(saveBar.last['meshcore-auto-welcome'].hasChanges).toBe(true));
    await act(async () => { await saveBar.last['meshcore-auto-welcome'].onSave(); });
    expect(postedBody()).toMatchObject({ target: 'channel', channelNames: ['#local', 'Public'] });
  });

  it('shows a legacy saved index as the channel now in that slot', async () => {
    routeFetch({ target: '0', channelNames: [] });
    render(<MeshCoreAutoWelcomeSection baseUrl="" sourceId="src-1" />);
    const pub = await screen.findByLabelText('0 · Public');
    await waitFor(() => expect((pub as HTMLInputElement).checked).toBe(true));
    expect(saveBar.last['meshcore-auto-welcome'].hasChanges).toBe(false);
    // Ticking another channel rewrites the target as names.
    fireEvent.click(screen.getByLabelText('2 · #local'));
    await act(async () => { await saveBar.last['meshcore-auto-welcome'].onSave(); });
    expect(postedBody()).toMatchObject({ target: 'channel', channelNames: ['Public', '#local'] });
  });

  it('keeps a saved name that no slot carries, so it can be unticked', async () => {
    routeFetch({ channelNames: ['#gone'] });
    render(<MeshCoreAutoWelcomeSection baseUrl="" sourceId="src-1" />);
    expect(await screen.findByText(/#gone/)).toBeTruthy();
  });

  it('warns when more channels are ticked than Max welcomes per hour', async () => {
    routeFetch({ channelNames: ['#local', 'Public'], maxPerHour: 2 });
    render(<MeshCoreAutoWelcomeSection baseUrl="" sourceId="src-1" />);
    await screen.findByLabelText('2 · #local');
    expect(screen.queryByRole('alert')).toBeNull(); // 2 channels, cap 2: fine
    fireEvent.change(document.getElementById('mcWelcomeMaxPerHour') as HTMLInputElement, { target: { value: '1' } });
    fireEvent.blur(document.getElementById('mcWelcomeMaxPerHour') as HTMLInputElement);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/no welcome can go out until you raise the cap or untick channels/);
    // Unticking a channel clears it.
    fireEvent.click(screen.getByLabelText('0 · Public'));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('does not count ticked names that no channel carries against the cap', async () => {
    routeFetch({ channelNames: ['#local', '#gone', '#also-gone'], maxPerHour: 1 });
    render(<MeshCoreAutoWelcomeSection baseUrl="" sourceId="src-1" />);
    await screen.findByText(/#gone/);
    expect(screen.queryByRole('alert')).toBeNull(); // only #local resolves: 1 of 1
  });

  it('unticking then re-ticking the same box is not an unsaved change', async () => {
    routeFetch({ channelNames: ['#local', 'Public'] });
    render(<MeshCoreAutoWelcomeSection baseUrl="" sourceId="src-1" />);
    const local = await screen.findByLabelText('2 · #local');
    await waitFor(() => expect((local as HTMLInputElement).checked).toBe(true));
    fireEvent.click(local);
    await waitFor(() => expect(saveBar.last['meshcore-auto-welcome'].hasChanges).toBe(true));
    fireEvent.click(local); // re-ticked: now ['Public', '#local'], same set
    await waitFor(() => expect(saveBar.last['meshcore-auto-welcome'].hasChanges).toBe(false));
  });

  it('shows the advert toggle with its airtime help, and the wait only when on', async () => {
    routeFetch();
    render(<MeshCoreAutoWelcomeSection baseUrl="" sourceId="src-1" />);
    const toggle = (await screen.findByLabelText(/Send a flood advert before each welcome/)) as HTMLInputElement;
    await waitFor(() => expect(toggle.checked).toBe(true));
    expect(screen.getByText(/one mesh-wide flood advert plus the welcome/)).toBeTruthy();
    expect(screen.getByText(/auto-add/)).toBeTruthy();
    expect(document.getElementById('mcWelcomeAdvertWait')).not.toBeNull();
    fireEvent.click(toggle);
    expect(document.getElementById('mcWelcomeAdvertWait')).toBeNull();
    await act(async () => { await saveBar.last['meshcore-auto-welcome'].onSave(); });
    expect(postedBody()).toMatchObject({ advertBeforeWelcome: false, advertWaitSeconds: 60 });
  });
});
