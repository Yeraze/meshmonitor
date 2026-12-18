/**
 * @vitest-environment jsdom
 *
 * The leave guard (Task 5.3, 17-02's discard sheet): with radio edits queued,
 * a link out of the device's settings opens "Discard unsaved changes?" with
 * today's words. Keep editing stays with the edits; Discard changes puts them
 * back and follows the link. Links inside the settings never ask. The 17-02
 * board itself (a channel's edits) is checked in 12-02-channel-edit.test.tsx (Task 5.5).
 */
import type { ReactNode } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { g2, goBack, goForward, goTo, mqtt, realUrl, renderSettings } from './renderSettings';
import { markAppReload } from '../../../utils/appReload';

vi.mock('../../../contexts/WebSocketContext', async (orig) => ({
  ...(await orig<object>()),
  WebSocketProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('../../../App', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('app') }));

async function editHops() {
  const hops = await screen.findByLabelText('Hop Limit', {}, { timeout: 5000 });
  await waitFor(() => expect(hops).toHaveValue(3));
  fireEvent.change(hops, { target: { value: '5' } });
  fireEvent.change(screen.getByLabelText('Transmit Power (dBm)'), { target: { value: '20' } });
}
const railLink = () => within(screen.getByRole('navigation', { name: 'Devices' })).getByRole('link', { name: /Athens MQTT/ });

describe('leave guard', () => {
  it('switching device asks first; Keep editing stays with the edits', async () => {
    renderSettings(`${g2}/settings/lora`);
    await editHops();
    fireEvent.click(railLink());
    const sheet = await screen.findByRole('dialog', { name: 'Discard unsaved changes?' });
    expect(sheet).toHaveTextContent('You have changes that are not saved to the device. Opening another item drops them.');
    expect(sheet).toHaveTextContent('LoRa2 changes');
    expect(sheet).toHaveTextContent('Hop Limit and Transmit Power (dBm), not saved');
    fireEvent.click(within(sheet).getByRole('button', { name: 'Keep editing' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(realUrl()).toBe(`${g2}/settings/lora`);
    expect(screen.getByLabelText('Hop Limit')).toHaveValue(5);
  });

  it('Discard changes puts the edits back and follows the link', async () => {
    renderSettings(`${g2}/settings/lora`);
    await editHops();
    fireEvent.click(railLink());
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Discard unsaved changes?' })).getByRole('button', { name: 'Discard changes' }));
    await waitFor(() => expect(realUrl()).toBe(`${mqtt}/settings/node-display`));
  });

  it('moving between categories never asks', async () => {
    renderSettings(`${g2}/settings/lora`);
    await editHops();
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Settings' })).getByRole('link', { name: 'Node Identity' }));
    await waitFor(() => expect(realUrl()).toBe(`${g2}/settings/identity`));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('with nothing queued, links leave at once', async () => {
    renderSettings(`${g2}/settings/lora`);
    await screen.findByLabelText('Hop Limit', {}, { timeout: 5000 });
    fireEvent.click(railLink());
    await waitFor(() => expect(realUrl()).toBe(`${mqtt}/settings/node-display`));
  });

  // The phone switcher is not reachable from settings (their pages draw their own bar, no device header);
  // the 768–1023 px drawer is the guarded link whose own onClick closes a layer.
  it('a guarded link still runs its own onClick: the drawer closes, then one sheet asks (D9c)', async () => {
    renderSettings(`${g2}/settings/lora`, { width: 900 });
    const hops = await screen.findByLabelText('Hop Limit', {}, { timeout: 5000 });
    await waitFor(() => expect(hops).toHaveValue(3));
    fireEvent.change(hops, { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Show sidebar' }));
    fireEvent.click(await screen.findByTestId('settings-back'));
    await screen.findByRole('dialog', { name: 'Discard unsaved changes?' });
    expect(screen.queryByRole('navigation', { name: 'Settings' })).toBeNull();
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    // Discard changes follows the link though the drawer (and its link) is gone.
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
    await waitFor(() => expect(realUrl()).toBe(g2));
  });

  // Reload, closing the tab or leaving the site asks through the browser while edits are queued.
  describe('in-app Back', () => {
    /** Opens LoRa from the device's Home, so the entry before settings is known. */
    async function fromHome() {
      renderSettings(g2);
      await screen.findByRole('complementary', { name: 'Station G2' }, { timeout: 5000 });
      goTo(`${g2}/settings/lora`);
      await editHops();
      await screen.findByRole('region', { name: 'Unsaved radio changes' });
    }
    const sheet = () => screen.findByRole('dialog', { name: 'Discard unsaved changes?' });

    it('Back out of settings asks first; the edits stay', async () => {
      await fromHome();
      goBack();
      expect(await sheet()).toHaveTextContent('LoRa2 changes');
      expect(realUrl()).toBe(`${g2}/settings/lora`);
      expect(screen.getByLabelText('Hop Limit')).toHaveValue(5);
    });

    it('Keep editing stays with the edits, and a second Back asks again', async () => {
      await fromHome();
      goBack();
      fireEvent.click(within(await sheet()).getByRole('button', { name: 'Keep editing' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(realUrl()).toBe(`${g2}/settings/lora`);
      expect(screen.getByLabelText('Hop Limit')).toHaveValue(5);
      goBack();
      expect(await sheet()).toBeInTheDocument();
    });

    it('a second Back while the sheet is open keeps asking; the edits stay, and Discard lands before the page', async () => {
      await fromHome();
      goBack();
      await sheet();
      goBack();
      await new Promise((r) => setTimeout(r, 50));
      expect(screen.getByRole('dialog', { name: 'Discard unsaved changes?' })).toBeInTheDocument();
      expect(realUrl()).toBe(`${g2}/settings/lora`);
      expect(screen.getByLabelText('Hop Limit')).toHaveValue(5);
      fireEvent.click(within(await sheet()).getByRole('button', { name: 'Discard changes' }));
      await waitFor(() => expect(realUrl()).toBe(g2));
    });

    it('Forward while the sheet is open goes nowhere, and Discard still lands before the page', async () => {
      await fromHome();
      goBack();
      await sheet();
      goForward();
      await new Promise((r) => setTimeout(r, 50));
      expect(realUrl()).toBe(`${g2}/settings/lora`);
      fireEvent.click(within(await sheet()).getByRole('button', { name: 'Discard changes' }));
      await waitFor(() => expect(realUrl()).toBe(g2));
    });

    it('Discard changes puts the edits back and goes back', async () => {
      await fromHome();
      goBack();
      fireEvent.click(within(await sheet()).getByRole('button', { name: 'Discard changes' }));
      await waitFor(() => expect(realUrl()).toBe(g2));
    });

    it('Back between two settings categories never asks', async () => {
      await fromHome();
      goTo(`${g2}/settings/device`);
      await waitFor(() => expect(realUrl()).toBe(`${g2}/settings/device`));
      goBack();
      await waitFor(() => expect(realUrl()).toBe(`${g2}/settings/lora`));
      await new Promise((r) => setTimeout(r, 50));
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('once the edits are discarded, one Back leaves at once', async () => {
      await fromHome();
      fireEvent.click(within(await screen.findByRole('region', { name: 'Unsaved radio changes' })).getByRole('button', { name: 'Discard' }));
      await waitFor(() => expect(screen.queryByRole('region', { name: 'Unsaved radio changes' })).toBeNull());
      goBack();
      await waitFor(() => expect(realUrl()).toBe(g2));
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('after a Back that stays inside settings, the next Back out still asks', async () => {
      renderSettings(g2);
      await screen.findByRole('complementary', { name: 'Station G2' }, { timeout: 5000 });
      goTo(`${g2}/settings/identity`);
      await waitFor(() => expect(realUrl()).toBe(`${g2}/settings/identity`));
      // The frame (and its guard) is up before moving on.
      await screen.findByRole('navigation', { name: 'Settings' }, { timeout: 5000 });
      goTo(`${g2}/settings/lora`);
      await editHops();
      await screen.findByRole('region', { name: 'Unsaved radio changes' });
      goBack();
      await waitFor(() => expect(realUrl()).toBe(`${g2}/settings/identity`));
      expect(screen.queryByRole('dialog')).toBeNull();
      goBack();
      expect(await sheet()).toBeInTheDocument();
      expect(realUrl()).toBe(`${g2}/settings/identity`);
    });

    it('Discard on Back with radio edits still held lands where Back was going and stays guarded', async () => {
      // A page edit (pending) on top of queued radio edits: Back to a settings page discards only the page edit.
      renderSettings(g2);
      await screen.findByRole('complementary', { name: 'Station G2' }, { timeout: 5000 });
      goTo(`${g2}/settings/identity`);
      await waitFor(() => expect(realUrl()).toBe(`${g2}/settings/identity`));
      // The frame (and its guard) is up before moving on.
      await screen.findByRole('navigation', { name: 'Settings' }, { timeout: 5000 });
      goTo(`${g2}/settings/lora`);
      await editHops();
      goTo(`${g2}/settings/channels/1`);
      fireEvent.change(await screen.findByLabelText('Channel Name', {}, { timeout: 5000 }), { target: { value: 'gauntlet2' } });
      goBack();
      fireEvent.click(within(await sheet()).getByRole('button', { name: 'Discard changes' }));
      await waitFor(() => expect(realUrl()).toBe(`${g2}/settings/lora`));
      expect(screen.getByLabelText('Hop Limit')).toHaveValue(5);
      goBack();
      await waitFor(() => expect(realUrl()).toBe(`${g2}/settings/identity`));
      goBack();
      expect(await sheet()).toBeInTheDocument();
    });

    it('with nothing queued, Back leaves at once', async () => {
      renderSettings(g2);
      await screen.findByRole('complementary', { name: 'Station G2' }, { timeout: 5000 });
      goTo(`${g2}/settings/lora`);
      await screen.findByLabelText('Hop Limit', {}, { timeout: 5000 });
      goBack();
      await waitFor(() => expect(realUrl()).toBe(g2));
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  describe('reload and closing the tab', () => {
    const unloadPrevented = () => {
      const ev = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(ev);
      return ev.defaultPrevented;
    };

    it('reload asks while edits are queued', async () => {
      renderSettings(`${g2}/settings/lora`);
      await editHops();
      await screen.findByRole('region', { name: 'Unsaved radio changes' });
      expect(unloadPrevented()).toBe(true);
    });

    it('the app\'s own reload (logout, Data › Reset) does not ask', async () => {
      renderSettings(`${g2}/settings/lora`);
      await editHops();
      await screen.findByRole('region', { name: 'Unsaved radio changes' });
      const undo = markAppReload();
      expect(unloadPrevented()).toBe(false);
      undo();
      expect(unloadPrevented()).toBe(true);
    });

    it('no prompt without edits', async () => {
      renderSettings(`${g2}/settings/lora`);
      await screen.findByLabelText('Hop Limit', {}, { timeout: 5000 });
      expect(unloadPrevented()).toBe(false);
    });

    it('no prompt once the edits are discarded', async () => {
      renderSettings(`${g2}/settings/lora`);
      await editHops();
      fireEvent.click(within(await screen.findByRole('region', { name: 'Unsaved radio changes' })).getByRole('button', { name: 'Discard' }));
      await waitFor(() => expect(screen.queryByRole('region', { name: 'Unsaved radio changes' })).toBeNull());
      expect(unloadPrevented()).toBe(false);
    });
  });
});
