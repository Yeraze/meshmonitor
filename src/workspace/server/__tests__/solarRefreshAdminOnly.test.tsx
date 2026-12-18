/**
 * @vitest-environment jsdom
 *
 * #6365: Solar's Refresh Now was enabled for a settings writer who is not an
 * admin, though `POST /api/solar/refresh` is admin-only, so the press could
 * only fail. It is off for them, with the other admin runs' reason.
 */
import { describe, it, expect } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { grants, renderServer } from './serverHarness';

describe('Solar Refresh Now for a non-admin', () => {
  it('is off, with today\'s reason', async () => {
    renderServer('/server/background-jobs', {
      permissions: grants({ write: true }),
      settings: { solarMonitoringEnabled: '1' },
    } as never);
    const button = await screen.findByRole('button', { name: 'Refresh Now' }, { timeout: 10_000 });
    await waitFor(() => expect(button).toBeDisabled());
    expect(button).toHaveAttribute('title', 'Only an administrator can run this job. It works on every source.');
  });
});
