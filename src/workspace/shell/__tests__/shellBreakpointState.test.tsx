/**
 * @vitest-environment jsdom
 *
 * Crossing the 768 px breakpoint swaps the shell's chrome (rail and sidebar on
 * a desktop, header and tab bar on a phone) but keeps the open page mounted, so
 * its local state survives a resize (Yeraze/meshmonitor#6798 known open bug).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { act, fireEvent, screen } from '@testing-library/react';
import { renderWorkspace } from '../../test/renderWorkspace';
import { ToastProvider } from '../../../components/ToastContainer';
import WorkspaceShell from '../WorkspaceShell';

const phone = vi.hoisted(() => {
  let on = false;
  const listeners = new Set<() => void>();
  return {
    get: () => on,
    set: (next: boolean) => { on = next; listeners.forEach((l) => l()); },
    subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; },
  };
});
vi.mock('../useIsPhone', async (orig) => {
  const { useSyncExternalStore } = await import('react');
  return { ...(await orig<object>()), useIsPhone: () => useSyncExternalStore(phone.subscribe, phone.get) };
});
afterEach(() => phone.set(false));

function Counter() {
  const [n, setN] = useState(0);
  return <button type="button" onClick={() => setN(n + 1)}>count {n}</button>;
}

const rail = () => screen.queryByRole('navigation', { name: 'Devices' });
const tabBar = () => screen.queryByRole('navigation', { name: 'Tabs' });

describe('the shell across the phone breakpoint', () => {
  it('keeps the open page mounted, and swaps only the chrome', async () => {
    renderWorkspace(
      <ToastProvider>
        <WorkspaceShell>
          <Counter />
        </WorkspaceShell>
      </ToastProvider>,
      { route: '/overview' },
    );
    fireEvent.click(await screen.findByRole('button', { name: 'count 0' }));
    expect(await screen.findByRole('navigation', { name: 'Devices' })).toBeTruthy();
    expect(tabBar()).toBeNull();

    act(() => phone.set(true));
    expect(screen.getByRole('button', { name: 'count 1' })).toBeTruthy();
    expect(rail()).toBeNull();
    expect(tabBar()).toBeTruthy();

    act(() => phone.set(false));
    expect(screen.getByRole('button', { name: 'count 1' })).toBeTruthy();
    expect(rail()).toBeTruthy();
    expect(tabBar()).toBeNull();
  });
});
