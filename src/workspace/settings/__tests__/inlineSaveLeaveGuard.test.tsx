/**
 * @vitest-environment jsdom
 *
 * Node Display's inline-Save rows (inactive threshold / interval / cooldown,
 * LocalStats interval) keep a draft until Save: a link or Back that leaves
 * the page with that draft asks first, on a radio (the frame's guard) and on
 * a broker (no radio frame: the page holds its own). After Save, nothing asks.
 * A save-as-you-go number typed and left without a blur or Enter is held the
 * same way: leaving asks, and it is never saved silently as the page unmounts.
 */
import type { ReactNode } from 'react';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { g2, goBack, goTo, mqtt, realUrl, renderSettings } from './renderSettings';
import { meshmonitorFixtures } from './meshmonitorFixtures';

vi.mock('../../../contexts/WebSocketContext', async (orig) => ({
  ...(await orig<object>()),
  WebSocketProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('../../../App', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('app') }));

afterEach(() => vi.restoreAllMocks());

const T = { timeout: 10_000 };
const THRESHOLD = 'Inactive Node Notification Threshold (hours)';
const sheet = () => screen.findByRole('dialog', { name: 'Discard unsaved changes?' });
const sidebarLink = (name: string) => within(screen.getByRole('navigation', { name: 'Settings' })).getByRole('link', { name });
const settingsPosts = () =>
  vi
    .mocked(fetch)
    .mock.calls.filter(([u, init]) => init?.method === 'POST' && new URL(String(u), 'http://x').pathname === '/api/settings')
    .map(([u, init]) => ({ url: String(u), body: JSON.parse(String(init?.body)) as Record<string, string> }));

describe('inline-Save rows and the leave guard', () => {
  for (const [name, device] of [['a radio', g2], ['a broker', mqtt]] as const) {
    it(`on ${name}, an unsaved inline row asks before a link leaves; Keep editing keeps it`, async () => {
      renderSettings(`${device}/settings/node-display`, { fixtures: meshmonitorFixtures() });
      fireEvent.change(await screen.findByLabelText(THRESHOLD, {}, T), { target: { value: '7' } });
      fireEvent.click(sidebarLink('Telemetry'));
      const s = await sheet();
      expect(s).toHaveTextContent(THRESHOLD);
      fireEvent.click(within(s).getByRole('button', { name: 'Keep editing' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(realUrl()).toBe(`${device}/settings/node-display`);
      expect(screen.getByLabelText(THRESHOLD)).toHaveValue(7);
    });
  }

  it('Back with an unsaved inline row asks', async () => {
    renderSettings(`${g2}/settings/telemetry`, { fixtures: meshmonitorFixtures() });
    await screen.findByRole('navigation', { name: 'Settings' }, T);
    goTo(`${g2}/settings/node-display`);
    fireEvent.change(await screen.findByLabelText(THRESHOLD, {}, T), { target: { value: '7' } });
    goBack();
    await sheet();
    expect(realUrl()).toBe(`${g2}/settings/node-display`);
  });

  // Two inline groups on one page: each draft stays guarded until it is saved or reverted.
  const LOCAL_STATS = 'LocalStats Collection Interval (minutes)';
  const editBoth = async () => {
    renderSettings(`${g2}/settings/node-display`, { fixtures: meshmonitorFixtures() });
    fireEvent.change(await screen.findByLabelText(THRESHOLD, {}, T), { target: { value: '7' } });
    const advanced = screen.getByRole('button', { name: /^Advanced/ });
    if (advanced.getAttribute('aria-expanded') !== 'true') fireEvent.click(advanced);
    const b = await screen.findByLabelText(LOCAL_STATS, {}, T);
    const before = (b as HTMLInputElement).value;
    fireEvent.change(b, { target: { value: String(Number(before) + 5) } });
    return { b, before };
  };
  const expectStillGuarded = async () => {
    fireEvent.click(sidebarLink('Telemetry'));
    const s = await sheet();
    expect(s).toHaveTextContent(THRESHOLD);
    expect(s).not.toHaveTextContent(LOCAL_STATS);
    expect(realUrl()).toBe(`${g2}/settings/node-display`);
  };

  it('edit group A, edit group B, save B: leaving still asks about A', async () => {
    const { b } = await editBoth();
    fireEvent.click(within(b.closest('section') as HTMLElement).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(settingsPosts().some((p) => 'localStatsIntervalMinutes' in p.body)).toBe(true));
    await screen.findByText('Saved', {}, T);
    await expectStillGuarded();
  });

  it('edit group A, edit group B, revert B: leaving still asks about A', async () => {
    const { b, before } = await editBoth();
    fireEvent.change(b, { target: { value: before } });
    await expectStillGuarded();
  });

  it('with both groups edited, the sheet lists both and Discard leaves', async () => {
    await editBoth();
    fireEvent.click(sidebarLink('Telemetry'));
    const s = await sheet();
    expect(s).toHaveTextContent(THRESHOLD);
    expect(s).toHaveTextContent(LOCAL_STATS);
    fireEvent.click(within(s).getByRole('button', { name: 'Discard changes' }));
    await waitFor(() => expect(realUrl()).toBe(`${g2}/settings/telemetry`));
  });

  it('after Save, a link leaves at once', async () => {
    renderSettings(`${g2}/settings/node-display`, { fixtures: meshmonitorFixtures() });
    fireEvent.change(await screen.findByLabelText(THRESHOLD, {}, T), { target: { value: '7' } });
    const group = screen.getByLabelText(THRESHOLD).closest('section') ?? document.body;
    fireEvent.click(within(group as HTMLElement).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(settingsPosts().some((p) => p.body.inactiveNodeThresholdHours === '7')).toBe(true));
    await screen.findByText('Saved', {}, T);
    fireEvent.click(sidebarLink('Telemetry'));
    await waitFor(() => expect(realUrl()).toBe(`${g2}/settings/telemetry`));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  // A save-as-you-go number saves on blur or Enter. Typed and left without either, it is held like
  // a draft: leaving asks, and nothing is saved behind the user's back when the page unmounts.
  const WINDOW = 'Node list & map window (hours)';
  const typeWindow = async () => {
    fireEvent.change(await screen.findByLabelText(WINDOW, {}, T), { target: { value: '48' } });
  };
  const windowPosts = () => settingsPosts().filter((p) => 'maxNodeAgeHours' in p.body);

  it('a save-as-you-go number typed and left by Back without a blur asks; Discard drops it, unsaved', async () => {
    renderSettings(`${g2}/settings/telemetry`, { fixtures: meshmonitorFixtures() });
    await screen.findByRole('navigation', { name: 'Settings' }, T);
    goTo(`${g2}/settings/node-display`);
    await typeWindow();
    goBack();
    const s = await sheet();
    expect(s).toHaveTextContent(WINDOW);
    expect(realUrl()).toBe(`${g2}/settings/node-display`);
    fireEvent.click(within(s).getByRole('button', { name: 'Discard changes' }));
    await waitFor(() => expect(realUrl()).toBe(`${g2}/settings/telemetry`));
    await new Promise((r) => setTimeout(r, 50));
    expect(windowPosts()).toEqual([]);
  });

  for (const [name, device] of [['a radio', g2], ['a broker', mqtt]] as const) {
    it(`on ${name}, a link out with a typed save-as-you-go number asks; Keep editing keeps it, unsaved`, async () => {
      renderSettings(`${device}/settings/node-display`, { fixtures: meshmonitorFixtures() });
      await typeWindow();
      fireEvent.click(sidebarLink('Telemetry'));
      const s = await sheet();
      expect(s).toHaveTextContent(WINDOW);
      fireEvent.click(within(s).getByRole('button', { name: 'Keep editing' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(realUrl()).toBe(`${device}/settings/node-display`);
      expect(screen.getByLabelText(WINDOW)).toHaveValue(48);
      expect(windowPosts()).toEqual([]);
    });
  }

  it('switching device with a typed save-as-you-go number asks, and Discard saves nothing to either device', async () => {
    renderSettings(`${g2}/settings/node-display`, { fixtures: meshmonitorFixtures() });
    await typeWindow();
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Devices' })).getByRole('link', { name: /^Athens MQTT/ }));
    const s = await sheet();
    fireEvent.click(within(s).getByRole('button', { name: 'Discard changes' }));
    await waitFor(() => expect(realUrl()).toMatch(new RegExp(`^${mqtt}`)));
    await new Promise((r) => setTimeout(r, 50));
    expect(windowPosts()).toEqual([]);
  });

  it('a typed save-as-you-go number still saves on Enter, and then nothing asks', async () => {
    renderSettings(`${g2}/settings/node-display`, { fixtures: meshmonitorFixtures() });
    await typeWindow();
    fireEvent.keyDown(screen.getByLabelText(WINDOW), { key: 'Enter' });
    await waitFor(() => expect(windowPosts()).toHaveLength(1));
    await screen.findByText('Saved', {}, T);
    fireEvent.click(sidebarLink('Telemetry'));
    await waitFor(() => expect(realUrl()).toBe(`${g2}/settings/telemetry`));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
