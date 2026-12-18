/**
 * @vitest-environment jsdom
 *
 * A device's settings with no page this viewer may open: on phone the
 * no-permission card sits on a settings page with its own Back bar and the
 * page's top inset, as every other settings page does, not bare under where
 * the (hidden) device header would be.
 */
import type { ReactNode } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { SOURCE_IDS } from '../../__fixtures__/athens';
import { g2, renderSettings } from './renderSettings';
import page from '../CategoryPage.module.css';

vi.mock('../../../contexts/WebSocketContext', async (orig) => ({
  ...(await orig<object>()),
  WebSocketProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('../../../App', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('app') }));

const connectionOnly = { bySource: { [SOURCE_IDS.g2]: { connection: { read: true, write: false } } } };

describe('settings with no page this viewer may open', () => {
  it('on phone: the card sits on a settings page with Back to Home', async () => {
    renderSettings(`${g2}/settings/lora`, { phone: true, permissions: connectionOnly });
    const card = await screen.findByText("You don't have permission to do this", {}, { timeout: 5000 });
    const main = card.closest('main');
    expect(main).toHaveClass(page.page);
    expect(main).toHaveAttribute('data-phone');
    expect(screen.getByTestId('settings-back')).toHaveAttribute('href', g2);
  });

  it('on desktop: the card alone, with no phone page around it', async () => {
    renderSettings(`${g2}/settings/lora`, { permissions: connectionOnly });
    const card = await screen.findByText("You don't have permission to do this", {}, { timeout: 5000 });
    expect(card.closest('main[data-phone]')).toBeNull();
  });

});
