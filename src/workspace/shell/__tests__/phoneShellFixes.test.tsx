/**
 * @vitest-environment jsdom
 *
 * The phone header (#6365 follow-ups): the quick squares leave out disabled
 * devices; Analysis and both dashboards draw their own header, so the shell
 * draws none; and the switcher and Connection card close when the layout
 * leaves the phone, so they do not reopen on the way back.
 */
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { act, fireEvent, screen } from '@testing-library/react';
import { renderWorkspace } from '../../test/renderWorkspace';
import { ToastProvider } from '../../../components/ToastContainer';
import { athensFixture, SOURCE_IDS } from '../../__fixtures__/athens';
import PhoneShell from '../PhoneShell';
import type { SidebarMode } from '../DeviceSidebar';
import { abbrevOf, type WorkspaceSource } from '../useWorkspaceSources';

function ws(id: string, name: string, status: WorkspaceSource['status'], type = 'meshtastic_tcp'): WorkspaceSource {
  const base = athensFixture.sources.find((s) => s.id === SOURCE_IDS.g2)!;
  return {
    ...base,
    id,
    name,
    type,
    enabled: status !== 'disabled',
    status,
    unread: 0,
    dmUnread: 0,
    replyUnread: 0,
    abbrev: abbrevOf(name),
    colorToken: 'var(--color-accent)',
    live: null,
  } as WorkspaceSource;
}

const OPEN = ws(SOURCE_IDS.g2, 'Station G2', 'connected');

let setPhone: (on: boolean) => void = () => {};
function Harness({ sources, openId, mode }: { sources: WorkspaceSource[]; openId: string | null; mode: SidebarMode }) {
  const [phone, set] = useState(true);
  setPhone = set;
  return (
    <ToastProvider>
      <PhoneShell sources={sources} openId={openId} home={null} mode={mode} phone={phone}>
        <p>page</p>
      </PhoneShell>
    </ToastProvider>
  );
}

const header = () => document.querySelector('header');
const switchButton = () => document.querySelector('[aria-label="Station G2: switch device"]');

describe('the phone header', () => {
  it('leaves disabled devices out of the quick squares', async () => {
    const sources = [OPEN, ws('src-b', 'Bravo Node', 'connected'), ws('src-off', 'Zulu Off', 'disabled')];
    renderWorkspace(<Harness sources={sources} openId={OPEN.id} mode="device" />, { route: `/source/${OPEN.id}`, phone: true });
    await screen.findByText('page');
    expect(screen.getByRole('link', { name: 'Bravo Node' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Zulu Off' })).toBeNull();
  });

  it.each(['/analysis', '/overview/analysis', '/overview/dashboard'])('draws no shell header on %s', async (route) => {
    renderWorkspace(<Harness sources={[OPEN]} openId={null} mode="overview" />, { route, phone: true });
    await screen.findByText('page');
    expect(header()).toBeNull();
  });

  it('draws no shell header on a Meshtastic device dashboard', async () => {
    renderWorkspace(<Harness sources={[OPEN]} openId={OPEN.id} mode="device" />, { route: `/source/${OPEN.id}/dashboard`, phone: true });
    await screen.findByText('page');
    expect(header()).toBeNull();
  });

  it('still draws the shell header on the Overview Home', async () => {
    renderWorkspace(<Harness sources={[OPEN]} openId={null} mode="overview" />, { route: '/overview', phone: true });
    await screen.findByText('page');
    expect(header()).not.toBeNull();
  });

  it('closes the switcher when the layout leaves the phone, so it does not reopen on return', async () => {
    renderWorkspace(<Harness sources={[OPEN]} openId={OPEN.id} mode="device" />, { route: `/source/${OPEN.id}`, phone: true });
    await screen.findByText('page');
    fireEvent.click(switchButton()!);
    expect(switchButton()).toHaveAttribute('aria-expanded', 'true');
    act(() => setPhone(false));
    act(() => setPhone(true));
    expect(switchButton()).toHaveAttribute('aria-expanded', 'false');
  });

  it('closes the Connection card when the layout leaves the phone, so it does not reopen on return', async () => {
    renderWorkspace(<Harness sources={[OPEN]} openId={OPEN.id} mode="device" />, { route: `/source/${OPEN.id}`, phone: true });
    const statusButton = await screen.findByRole('button', { name: 'Station G2: Connected' });
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(statusButton);
    expect(await screen.findByRole('dialog')).toBeTruthy();
    act(() => setPhone(false));
    act(() => setPhone(true));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
