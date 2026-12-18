/**
 * @vitest-environment jsdom
 *
 * The BLE PIN sheet's number field has its own id (#6365). It used to take
 * the trigger button's row id, so the page held two elements with one id.
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { HELTEC, renderMeshCore } from './renderMeshCore';

vi.mock('../../../contexts/WebSocketContext', async (orig) => (await import('./mocks')).wsMock(orig));

const duplicateIds = () => {
  const seen = new Map<string, number>();
  document.querySelectorAll('[id]').forEach((el) => seen.set(el.id, (seen.get(el.id) ?? 0) + 1));
  return [...seen].filter(([, n]) => n > 1).map(([id]) => id);
};

describe('BLE PIN sheet', () => {
  it('the PIN field has its own id, still named by its label', async () => {
    renderMeshCore(`${HELTEC}/settings/radio`);
    const trigger = await screen.findByRole('button', { name: /BLE PIN/ });
    await waitFor(() => expect(trigger).toBeEnabled());
    fireEvent.click(trigger);
    const pin = await screen.findByRole('spinbutton', { name: 'Six digits, 100000 to 999999.' });
    expect(pin.id).not.toBe(trigger.id);
    expect(duplicateIds()).toEqual([]);
  });
});
