/**
 * @vitest-environment jsdom
 *
 * Server › Security & privacy carries Classic's public-instance switches: the
 * main one (off by default) and its four redactions (on by default), which
 * only matter, and only take a change, while the main one is on. Admins save
 * them as they go; anyone else sees them read-only, as the other Privacy rows.
 */
import { describe, it, expect } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { SERVER_SETTINGS } from '../../__fixtures__/server';
import { grants, renderServer } from './serverHarness';
import pages from '../../settings/categories/SettingsPages.module.css';

const PATH = '/server/security';
const settingsWrites = (log: { writes: Array<{ path: string; body?: unknown }> }) => log.writes.filter((w) => w.path === '/api/settings').map((w) => w.body);
const SUBS = ['Hide long names (short name and node ID stay)', 'Hide public keys', 'Round times down to the hour', 'Hide message text'];
const sw = (name: string) => screen.getByRole('switch', { name });

describe('public-instance switches on Security & privacy', () => {
  it('an admin turns on public-instance mode and its four switches follow it', async () => {
    const { log } = renderServer(PATH);
    const main = await screen.findByRole('switch', { name: 'Public-instance mode' }, { timeout: 10_000 });
    expect(main).not.toBeChecked();
    for (const name of SUBS) {
      expect(sw(name), name).toBeChecked();
      expect(sw(name), name).toBeDisabled();
    }
    fireEvent.click(main);
    await waitFor(() => expect(settingsWrites(log)).toContainEqual({ publicInstanceModeEnabled: '1' }));
    for (const name of SUBS) await waitFor(() => expect(sw(name), name).toBeEnabled());
    fireEvent.click(sw('Round times down to the hour'));
    await waitFor(() => expect(settingsWrites(log)).toContainEqual({ publicInstanceRoundTimestamps: '0' }));
  });

  it('a settings writer who is not an admin sees them read-only', async () => {
    renderServer(PATH, { permissions: grants({ write: true }) });
    expect(await screen.findByRole('switch', { name: 'Public-instance mode' }, { timeout: 10_000 })).toBeDisabled();
    for (const name of SUBS) expect(sw(name), name).toBeDisabled();
  });

  it('warns, as Classic does, when public mode is on while the CoT/TAK feed is on', async () => {
    renderServer(PATH, { settings: { ...SERVER_SETTINGS, publicInstanceModeEnabled: '1', cotFeedEnabled: 'true' } });
    await screen.findByRole('switch', { name: 'Public-instance mode' }, { timeout: 10_000 });
    const warning = screen.getByText(/The CoT\/TAK feed is on\. It is not redacted/);
    expect(warning).toBeInTheDocument();
    // Inset like its sibling warnings, not flush against the card edge.
    expect(warning.closest(`.${pages.groupNote}`)).not.toBeNull();
  });

  it('no CoT warning while public mode is off', async () => {
    renderServer(PATH, { settings: { ...SERVER_SETTINGS, cotFeedEnabled: 'true' } });
    await screen.findByRole('switch', { name: 'Public-instance mode' }, { timeout: 10_000 });
    expect(screen.queryByText(/The CoT\/TAK feed is on/)).toBeNull();
  });

  it('the switches sit under their own "Anonymous viewers" heading, apart from noindex', async () => {
    renderServer(PATH);
    const main = await screen.findByRole('switch', { name: 'Public-instance mode' }, { timeout: 10_000 });
    const heading = screen.getByRole('heading', { name: 'Anonymous viewers' });
    expect(heading.compareDocumentPosition(main) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(heading.compareDocumentPosition(sw('Discourage search engine & LLM indexing')) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  });

  it('allow anonymous sending is off by default and saves 1 when turned on', async () => {
    const { log } = renderServer(PATH);
    const s = await screen.findByRole('switch', { name: 'Allow anonymous sending' }, { timeout: 10_000 });
    expect(s).not.toBeChecked();
    fireEvent.click(s);
    await waitFor(() => expect(settingsWrites(log)).toEqual([{ allowAnonymousSend: '1' }]));
  });

  it('shows the radio warning next to it, and the switch stays enabled with public-instance mode off', async () => {
    renderServer(PATH);
    const s = await screen.findByRole('switch', { name: 'Allow anonymous sending' }, { timeout: 10_000 });
    expect(s).toBeEnabled();
    expect(screen.getByText(/^Visitors who are not signed in can send messages to the mesh\./)).toBeInTheDocument();
  });
});
