/**
 * @vitest-environment jsdom
 *
 * Read-only password in the Repeater settings form (#6682): offered only on
 * firmware 1.19.0 or newer, write-only, with a clear checkbox like the guest
 * password.
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('react-i18next', async () => {
  const { createReactI18nextMock } = await import('../../test/mockI18n');
  return createReactI18nextMock((key: string) => key);
});

import { RepeaterSettingsForm } from './RepeaterSettingsForm';
import type { RemoteSettingsGroup } from './hooks/useMeshCore';

function setup(over: Partial<React.ComponentProps<typeof RepeaterSettingsForm>> = {}) {
  const onSave = vi.fn().mockResolvedValue({ results: { roPassword: { ok: true, changed: true } }, drifted: false });
  render(
    <RepeaterSettingsForm
      values={{ advertInterval: 120, allowReadOnly: false }}
      guestPasswordSet={false}
      firmwareVersion="v1.19.0"
      canWrite
      onSave={onSave}
      {...over}
    />,
  );
  return { onSave };
}

const roField = () => document.getElementById('mc-rep-ro-password') as HTMLInputElement | null;

describe('RepeaterSettingsForm — read-only password (#6682)', () => {
  it('is hidden before 1.19 and when the version is unknown', () => {
    setup({ firmwareVersion: 'v1.18.0' });
    expect(roField()).toBeNull();
  });

  it('is hidden when the version is unknown', () => {
    setup({ firmwareVersion: null });
    expect(roField()).toBeNull();
  });

  it('is hidden on a Room Server even on 1.19', () => {
    setup({
      mode: 'remote',
      deviceType: 'room',
      loadedGroups: new Set<RemoteSettingsGroup>(['access']),
      onReadGroup: vi.fn(),
    });
    expect(roField()).toBeNull();
  });

  it('on 1.19 sends only the read-only password when typed', async () => {
    const { onSave } = setup({ roPasswordSet: false });
    expect(screen.getByTestId('repeater-ro-state').textContent).toBe('meshcore.repeater.ro_unset');
    fireEvent.change(roField()!, { target: { value: 'ro-pw' } });
    fireEvent.click(screen.getByTestId('repeater-save'));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ roPassword: 'ro-pw' }));
  });

  it('clears it with the checkbox when one is set', async () => {
    const { onSave } = setup({ roPasswordSet: true });
    expect(screen.getByTestId('repeater-ro-state').textContent).toBe('meshcore.repeater.ro_set');
    fireEvent.click(screen.getByTestId('repeater-clear-ro'));
    expect(roField()!.disabled).toBe(true);
    fireEvent.click(screen.getByTestId('repeater-save'));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ roPassword: '' }));
  });

  it('refuses a value over 15 bytes', () => {
    setup();
    fireEvent.change(roField()!, { target: { value: 'x'.repeat(16) } });
    expect(screen.getByTestId('repeater-ro-state').textContent).toBe('meshcore.repeater.password_invalid_ro');
    expect((screen.getByTestId('repeater-save') as HTMLButtonElement).disabled).toBe(true);
  });
});
