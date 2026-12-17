/**
 * @vitest-environment jsdom
 *
 * #6365: in the channel editor, pressing Secret must not re-key a channel. An
 * existing secret channel opens in Secret mode; pressing Secret again used to
 * generate a new key, and Hashtag then Secret dropped the original key, so a
 * save re-keyed the channel and cut it off from every other radio on it.
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { HELTEC, renderMeshCore } from './renderMeshCore';

vi.mock('../../../contexts/WebSocketContext', async (orig) => (await import('./mocks')).wsMock(orig));

// ops: 'b3BzLXNlY3JldC1rZXktMDE=' as hex.
const OPS_HEX = Array.from(atob('b3BzLXNlY3JldC1rZXktMDE='), (c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');
const secret = () => screen.getByLabelText('Secret (hex, 32 chars)') as HTMLInputElement;

async function editOps() {
  renderMeshCore(`${HELTEC}/settings/channels`);
  await screen.findByText('Key from the name');
  fireEvent.click(screen.getAllByRole('button', { name: /^Edit .*ops/ })[0]);
  await screen.findByLabelText('Secret (hex, 32 chars)');
  expect(secret().value).toBe(OPS_HEX);
}

describe('channel editor Secret mode', () => {
  it('pressing Secret on a secret channel keeps its key', async () => {
    await editOps();
    fireEvent.click(screen.getByRole('radio', { name: 'Secret' }));
    expect(secret().value).toBe(OPS_HEX);
  }, 30_000);

  it('Hashtag then Secret brings the original key back', async () => {
    await editOps();
    fireEvent.click(screen.getByRole('radio', { name: 'Hashtag' }));
    expect(screen.queryByLabelText('Secret (hex, 32 chars)')).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Secret' }));
    expect(secret().value).toBe(OPS_HEX);
  }, 30_000);

  it('a new channel switched to Secret still gets a fresh key', async () => {
    renderMeshCore(`${HELTEC}/settings/channels`);
    fireEvent.click(await screen.findByRole('button', { name: /Add channel/ }));
    fireEvent.click(await screen.findByRole('radio', { name: 'Secret' }));
    expect(secret().value).toMatch(/^[0-9a-f]{32}$/);
  }, 30_000);
});
