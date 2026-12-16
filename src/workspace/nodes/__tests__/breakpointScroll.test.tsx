/**
 * @vitest-environment jsdom
 *
 * U16 (#6365): the desktop table and the phone list are different scrollers,
 * so crossing 768 px used to start the new one at the top. The new one now
 * opens at the row the old one showed first.
 */
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { SOURCE_IDS, athensFixture } from '../../__fixtures__/athens';
import type { DeviceInfo } from '../../../types/device';
import { renderChat } from '../../chat/__tests__/renderChat';
import { withRowLayout } from './rowLayout';

vi.mock('../../../contexts/WebSocketContext', async (orig) => ({
  ...(await orig<object>()),
  WebSocketProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('../../../App', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('app') }));

const phone = vi.hoisted(() => {
  let on = false;
  const listeners = new Set<() => void>();
  return {
    get: () => on,
    set: (next: boolean) => { on = next; listeners.forEach((l) => l()); },
    subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; },
  };
});
vi.mock('../../shell/useIsPhone', async (orig) => {
  const { useSyncExternalStore } = await import('react');
  return { ...(await orig<object>()), useIsPhone: () => useSyncExternalStore(phone.subscribe, phone.get) };
});
afterEach(() => phone.set(false));

const now = Math.floor(Date.now() / 1000);
const many: DeviceInfo[] = Array.from({ length: 300 }, (_, i) => {
  const n = String(i + 1).padStart(3, '0');
  const num = 0x10000000 + i;
  return { nodeNum: num, user: { id: `!${num.toString(16)}`, longName: `Bulk ${n}`, shortName: `B${n}`, hwModel: 9, role: '0' }, lastHeard: now - 120, hopsAway: 1 };
});
const fixtures = { 'GET /api/poll': () => ({ ...athensFixture.poll, nodes: many }) };

withRowLayout();
// jsdom has no Element.scrollTo, which the virtualizer scrolls with, and no scroll height, which caps it.
const prevScrollTo = Element.prototype.scrollTo;
let scrollHeight: { mockRestore(): void } | null = null;
beforeEach(() => {
  scrollHeight = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(300 * 64);
  Element.prototype.scrollTo = function scrollTo(this: Element, opts?: ScrollToOptions | number) {
    if (typeof opts === 'object' && opts.top !== undefined) this.scrollTop = opts.top;
    this.dispatchEvent(new Event('scroll'));
  } as Element['scrollTo'];
});
afterEach(() => {
  Element.prototype.scrollTo = prevScrollTo;
  scrollHeight?.mockRestore();
});

describe('Nodes across the phone breakpoint', () => {
  it('the phone list opens where the table was, and back', async () => {
    renderChat(`/source/${SOURCE_IDS.g2}/nodes`, { fixtures });
    const table = await screen.findByRole('table', {}, { timeout: 5000 });
    await within(table).findByRole('link', { name: 'Bulk 001' });
    const scroller = table.parentElement!;
    scroller.scrollTop = 57 * 150;
    fireEvent.scroll(scroller);
    await within(table).findByRole('link', { name: 'Bulk 151' });

    act(() => phone.set(true));
    const list = await screen.findByRole('list', { name: 'Nodes' });
    expect(await within(list).findByRole('button', { name: /Bulk 151/ })).toBeInTheDocument();
    expect(within(list).queryByRole('button', { name: /Bulk 001/ })).toBeNull();

    act(() => phone.set(false));
    const again = await screen.findByRole('table');
    expect(await within(again).findByRole('link', { name: 'Bulk 151' })).toBeInTheDocument();
    expect(within(again).queryByRole('link', { name: 'Bulk 001' })).toBeNull();
  });
});
