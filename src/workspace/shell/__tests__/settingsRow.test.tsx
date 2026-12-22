/**
 * @vitest-environment jsdom
 *
 * The device sidebar's settings row follows what the Settings route shows the
 * viewer (#6365 follow-up): an MQTT broker or bridge, and a viewer with
 * Settings but not Configuration, get a Settings row (their pages are In
 * MeshMonitor ones); a radio with Configuration keeps Device Configuration;
 * a viewer the route would show nothing gets no row.
 */
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { renderWorkspace, type RenderWorkspaceOptions } from '../../test/renderWorkspace';
import { SOURCE_IDS } from '../../__fixtures__/athens';
import { ToastProvider } from '../../../components/ToastContainer';
import WorkspaceShell from '../WorkspaceShell';

vi.mock('../../../contexts/WebSocketContext', async (orig) => ({
  ...(await orig<object>()),
  WebSocketProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

function renderShell(route: string, opts: RenderWorkspaceOptions = {}) {
  return renderWorkspace(
    <ToastProvider>
      <WorkspaceShell>
        <p>page</p>
      </WorkspaceShell>
    </ToastProvider>,
    { route, ...opts },
  );
}

const sidebar = (name: string) => screen.findByRole('complementary', { name });
const settingsLinks = (side: HTMLElement) =>
  within(side)
    .queryAllByRole('link')
    .filter((a) => /\/settings$/.test(a.getAttribute('href') ?? ''))
    .map((a) => [a.textContent, a.getAttribute('href')]);

describe('the device settings row', () => {
  it('an MQTT broker has a Settings row', async () => {
    renderShell(`/source/${SOURCE_IDS.mqtt}/nodes`);
    const side = await sidebar('Athens MQTT');
    await waitFor(() => expect(settingsLinks(side)).toEqual([['Settings', `/source/${SOURCE_IDS.mqtt}/settings`]]));
  });

  it('a viewer with Settings but no Configuration on a radio has a Settings row', async () => {
    renderShell(`/source/${SOURCE_IDS.g2}/nodes`, {
      permissions: { global: { settings: { read: true, write: false } }, bySource: { [SOURCE_IDS.g2]: { nodes: { read: true, write: false }, settings: { read: true, write: false } } } },
    });
    const side = await sidebar('Station G2');
    await waitFor(() => expect(settingsLinks(side)).toEqual([['Settings', `/source/${SOURCE_IDS.g2}/settings`]]));
  });

  it('Configuration on a radio keeps Device Configuration', async () => {
    renderShell(`/source/${SOURCE_IDS.g2}/nodes`);
    const side = await sidebar('Station G2');
    await waitFor(() => expect(settingsLinks(side)).toEqual([['Device Configuration', `/source/${SOURCE_IDS.g2}/settings`]]));
  });

  it('no row when the route would show the viewer nothing', async () => {
    renderShell(`/source/${SOURCE_IDS.g2}/nodes`, {
      permissions: { bySource: { [SOURCE_IDS.g2]: { nodes: { read: true, write: false } } } },
    });
    const side = await sidebar('Station G2');
    await within(side).findByRole('link', { name: /^Nodes/ });
    expect(settingsLinks(side)).toEqual([]);
  });
});
