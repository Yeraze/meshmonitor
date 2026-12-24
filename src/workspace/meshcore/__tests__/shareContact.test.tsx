/**
 * @vitest-environment jsdom
 *
 * #athens composer (#6370): the + menu offers today's Share contact and Share
 * my contact info beside Insert image. Picking one only inserts a token into
 * the draft; Send transmits it like any message.
 */
import { describe, it, expect, vi } from 'vitest';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { selfContactToken, listShareableContacts } from '../../../components/MeshCore/meshcoreContactShare';
import { mcContacts, mcStatus } from '../../__fixtures__/meshcore';
import { HELTEC, renderMeshCore } from './renderMeshCore';

vi.mock('../../../contexts/WebSocketContext', async (orig) => (await import('./mocks')).wsMock(orig));

const posts = () => vi.mocked(fetch).mock.calls.filter(([, i]) => (i?.method ?? 'GET').toUpperCase() === 'POST').length;

async function openMenu() {
  renderMeshCore(`${HELTEC}/channel/1`);
  await screen.findByText('Heading to Glyfada, will report back on the coast road');
  const box = document.querySelector('.message-input-container textarea') as HTMLTextAreaElement;
  fireEvent.click(await screen.findByRole('button', { name: 'Insert' }));
  return box;
}

describe('share a contact from the MeshCore channel composer', () => {
  it('the + menu offers Share contact and Share my contact info', async () => {
    await openMenu();
    expect(screen.getAllByRole('menuitem').map((e) => e.textContent)).toEqual([
      expect.stringContaining('Quick messages'),
      expect.stringContaining('Share contact'),
      expect.stringContaining('Share my contact info'),
      expect.stringContaining('Insert image'),
    ]);
  });

  it("Share my contact info inserts this radio's token and sends nothing", async () => {
    const box = await openMenu();
    const before = posts();
    fireEvent.click(screen.getByRole('menuitem', { name: /Share my contact info/ }));
    expect(box.value).toBe(selfContactToken(mcStatus.localNode));
    expect(posts()).toBe(before);
  });

  it("Share contact opens the picker and inserts the picked contact's token", async () => {
    const box = await openMenu();
    const before = posts();
    fireEvent.click(screen.getByRole('menuitem', { name: /^Share contact/ }));
    const list = await screen.findByRole('list', { name: 'Share contact' });
    act(() => {
      fireEvent.click(within(list).getByRole('button', { name: /Penteli Repeater/ }));
    });
    const penteli = listShareableContacts(mcContacts).find((c) => c.name === 'Penteli Repeater')!;
    expect(box.value).toBe(penteli.token);
    expect(screen.queryByRole('list', { name: 'Share contact' })).toBeNull();
    expect(posts()).toBe(before);
  });

  it("Share my contact info is disabled without the radio's key", async () => {
    renderMeshCore(`${HELTEC}/channel/1`, { meshcore: { selfKeyMissing: true } });
    await screen.findByText('Heading to Glyfada, will report back on the coast road');
    fireEvent.click(await screen.findByRole('button', { name: 'Insert' }));
    const self = screen.getByRole('menuitem', { name: /Share my contact info/ }) as HTMLButtonElement;
    expect(self.disabled).toBe(true);
    expect(self).toHaveAttribute('title', "Needs this radio's public key and name. Connect the Companion first.");
  });
});
