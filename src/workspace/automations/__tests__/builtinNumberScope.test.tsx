/**
 * @vitest-environment jsdom
 *
 * #6365: a built-in's page (shared by Meshtastic and MeshCore) had no number
 * scope, so a number field holding invalid text did not hold Save, and
 * Discard left the invalid text on screen. As on a rule's page, an invalid
 * number now blocks Save and Discard puts the field back.
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { AUTO, renderAutomations, settle } from './renderAutomations';

vi.mock('../../../contexts/WebSocketContext', async (orig) => (await import('../../meshcore/__tests__/mocks')).wsMock(orig));
vi.mock('../../../App', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('app') }));

const SENDS = '60 s cooldown per sender · stays quiet once 2 other nodes replied · DM replies are sent up to 3 times';

describe('a built-in page with an invalid number', () => {
  it('blocks Save, and Discard puts the field back', async () => {
    renderAutomations(`${AUTO}/auto-acknowledge`);
    await screen.findAllByText(SENDS);
    await settle();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Channel · IP: Tapback' }));
    const cooldown = screen.getByLabelText('Per-Sender Cooldown') as HTMLInputElement;
    fireEvent.change(cooldown, { target: { value: '' } });
    fireEvent.blur(cooldown);
    await screen.findByText('1 change in Auto Acknowledge');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled());
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect((screen.getByLabelText('Per-Sender Cooldown') as HTMLInputElement).value).toBe('60'));
  }, 30_000);
});
