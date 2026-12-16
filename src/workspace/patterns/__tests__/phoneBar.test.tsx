/**
 * @vitest-environment jsdom
 *
 * Phone sub-page headers (#6365 U20): every header with a back link and a
 * centred title uses the one PhoneBar grid, so a long back label or title ends
 * in an ellipsis instead of drawing over the other. jsdom has no layout, so
 * this checks the structure; the 390 px layout is checked in a browser.
 */
import { describe, it, expect, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import bar from '../PhoneBar.module.css';
import ChangePasswordPage from '../../you/ChangePasswordPage';
import { renderAccount } from '../../you/__tests__/accountHarness';
import { g2, renderSettings } from '../../settings/__tests__/renderSettings';
import { AUTO, renderAutomations } from '../../automations/__tests__/renderAutomations';

vi.mock('../../../contexts/WebSocketContext', async (orig) => (await import('../../meshcore/__tests__/mocks')).wsMock(orig));
vi.mock('../../../App', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('app') }));

/** The title sits in the shared grid with the back link and its truncating label. */
function expectPhoneBar(title: HTMLElement, backLabel: string) {
  expect(title).toHaveClass(bar.title);
  const header = title.parentElement!;
  expect(header).toHaveClass(bar.bar);
  const label = within(header).getByText(backLabel);
  expect(label).toHaveClass(bar.label);
  expect(label.parentElement).toHaveClass(bar.back);
  expect(label.parentElement!.parentElement).toBe(header);
}

describe('phone sub-page headers', () => {
  it('You › Change password', async () => {
    renderAccount(<ChangePasswordPage />, '/you/password', { phone: true });
    expectPhoneBar(await screen.findByRole('heading', { level: 1, name: 'Change Password' }), 'Sign-in & security');
  });

  it('a device settings category (Maintenance › Danger zone)', async () => {
    renderSettings(`${g2}/settings/maintenance/danger`, { phone: true });
    const back = await screen.findByTestId('settings-back', {}, { timeout: 10_000 });
    expect(back).toHaveClass(bar.back);
    const header = back.parentElement!;
    expect(header).toHaveClass(bar.bar);
    expect(within(header).getByRole('heading', { level: 1 })).toHaveClass(bar.title);
    expect(await within(back).findByText('Maintenance')).toHaveClass(bar.label);
  });

  it('a built-in automation with a long title (Cutoff Airtime Utilization Threshold)', async () => {
    renderAutomations(`${AUTO}/airtime-cutoff`, { phone: true });
    const title = await screen.findByRole('heading', { level: 1, name: 'Cutoff Airtime Utilization Threshold' }, { timeout: 10_000 });
    expectPhoneBar(title, 'Built-ins');
  });
});
