/**
 * @vitest-environment jsdom
 *
 * #6365: a ConfirmSheet opened from inside a <form> (Change password) is
 * portaled, but React still bubbles its submit to the outer form. That
 * re-ran the outer submit, which opened the sheet again, and a second
 * Confirm sent a second request. The sheet's own submit stops there.
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import ConfirmSheet from '../ConfirmSheet';

describe('ConfirmSheet inside a form', () => {
  it('confirming does not submit the outer form', async () => {
    const outer = vi.fn((e: { preventDefault(): void }) => e.preventDefault());
    const onConfirm = vi.fn();
    render(
      <form onSubmit={outer}>
        <ConfirmSheet open title="Change password?" body="Signs out other sessions" confirmLabel="Change password" onConfirm={onConfirm} onCancel={() => {}} />
      </form>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Change password' }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    expect(outer).not.toHaveBeenCalled();
  });
});
