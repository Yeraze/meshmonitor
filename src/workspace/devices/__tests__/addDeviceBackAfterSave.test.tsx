/**
 * @vitest-environment jsdom
 *
 * #6365: once Add device has saved the device, the flow edits that device
 * (saving again is a PUT). Back from step 2 used to reach the type step, and
 * a new type was then PUT onto the saved device. After a save, step 2 is the
 * start of the flow, as it is for Edit.
 */
import { describe, it, expect } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { renderDevices } from './devicesHarness';

async function addAndEditConnection() {
  const dialog = await screen.findByRole('dialog', { name: 'Add device' });
  fireEvent.click(within(dialog).getByRole('radio', { name: 'Meshtastic node' }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Next' }));
  fireEvent.change(await within(dialog).findByLabelText('Host / IP'), { target: { value: '192.168.1.52' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Next' }));
  fireEvent.change(await within(dialog).findByLabelText('Name'), { target: { value: 'Rooftop RAK' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
  fireEvent.click(await within(dialog).findByRole('button', { name: 'Edit connection' }));
  await within(dialog).findByLabelText('Host / IP');
  return dialog;
}

describe('Add device after Save', () => {
  it('desktop: step 2 offers no Back to the type step', async () => {
    renderDevices('/server/devices?add=1', { outcome: 'failed', stays: true });
    const dialog = await addAndEditConnection();
    expect(within(dialog).queryByRole('button', { name: 'Back' })).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
  });

  it('phone: the bar offers Cancel, not Back', async () => {
    renderDevices('/server/devices?add=1', { outcome: 'failed', stays: true, phone: true } as never);
    const dialog = await screen.findByRole('dialog', { name: 'Add device' });
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Meshtastic node' }));
    fireEvent.change(await within(dialog).findByLabelText('Host / IP'), { target: { value: '192.168.1.52' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Next' }));
    fireEvent.change(await within(dialog).findByLabelText('Name'), { target: { value: 'Rooftop RAK' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Edit connection' }));
    await within(dialog).findByLabelText('Host / IP');
    expect(within(dialog).queryByRole('button', { name: 'Back' })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(within(dialog).queryByText('What are you connecting?')).toBeNull();
  });
});
