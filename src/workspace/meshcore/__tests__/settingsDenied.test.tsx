/**
 * @vitest-environment jsdom
 *
 * A MeshCore radio's settings with no page this viewer may open: on phone the
 * no-permission card sits on a settings page with Back to Home and the page's
 * top inset, as every other settings page does.
 */
import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import page from '../../settings/CategoryPage.module.css';
import { HELTEC, renderMeshCore } from './renderMeshCore';

vi.mock('../../../contexts/WebSocketContext', async (orig) => (await import('./mocks')).wsMock(orig));

describe('MeshCore settings with no page this viewer may open', () => {
  it('on phone: the card sits on a settings page with Back to Home', async () => {
    renderMeshCore(`${HELTEC}/settings/radio`, {
      phone: true,
      permissions: { bySource: { 'src-heltec': { connection: { read: true, write: false } } } },
    });
    const card = await screen.findByText("You don't have permission to do this", {}, { timeout: 5000 });
    expect(card.closest('main')).toHaveClass(page.page);
    expect(screen.getByTestId('settings-back')).toHaveAttribute('href', HELTEC);
  });
});
