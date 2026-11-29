/** @vitest-environment jsdom */
/**
 * #6600: estimated battery percent in the node chips, and the chemistry
 * selector that drives it.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NodeStatChips } from './NodeStatChips';
import { BatteryChemistrySelect } from './BatteryChemistrySelect';

const api = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }));
vi.mock('../../services/api', () => ({ default: api }));

const KEY = 'ab'.repeat(32);

function withClient(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

describe('NodeStatChips battery estimate', () => {
  beforeEach(() => {
    api.get.mockReset();
    api.put.mockReset();
  });

  it('estimates from voltage with the default chemistry (no provider)', () => {
    render(<NodeStatChips voltage={3.99} nodeId={KEY} />);
    expect(screen.getByText(/~80%/)).toBeTruthy();
  });

  it('does not estimate when the node reports batteryLevel', () => {
    render(<NodeStatChips voltage={3.99} batteryLevel={42} nodeId={KEY} />);
    expect(screen.queryByText(/~/)).toBeNull();
    expect(screen.getByText(/42%/)).toBeTruthy();
  });

  it('uses the stored chemistry', async () => {
    api.get.mockResolvedValue({ success: true, data: { [KEY]: 'lifepo4' } });
    withClient(<NodeStatChips voltage={3.3} nodeId={KEY} />);
    await waitFor(() => expect(screen.getByText(/~60%/)).toBeTruthy());
  });

  it('shows no percent for unknown chemistry', async () => {
    api.get.mockResolvedValue({ success: true, data: { [KEY]: 'unknown' } });
    withClient(<NodeStatChips voltage={3.99} nodeId={KEY} />);
    await waitFor(() => expect(api.get).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByText(/~/)).toBeNull());
  });
});

describe('BatteryChemistrySelect', () => {
  beforeEach(() => {
    api.get.mockReset().mockResolvedValue({ success: true, data: {} });
    api.put.mockReset().mockResolvedValue({ success: true });
  });

  it('saves a chosen chemistry, and clears the row when the default is picked', async () => {
    withClient(<BatteryChemistrySelect nodeId={KEY} canEdit />);
    const select = (await screen.findByRole('combobox')) as HTMLSelectElement;
    expect(select.value).toBe('nmc');

    fireEvent.change(select, { target: { value: 'lifepo4' } });
    await waitFor(() =>
      expect(api.put).toHaveBeenCalledWith(`/api/battery-chemistry/${KEY}`, { chemistry: 'lifepo4' }),
    );

    fireEvent.change(select, { target: { value: 'nmc' } });
    await waitFor(() => expect(api.put).toHaveBeenLastCalledWith(`/api/battery-chemistry/${KEY}`, { chemistry: null }));
  });

  it('is read-only without permission', async () => {
    api.get.mockResolvedValue({ success: true, data: { [KEY]: 'lipo' } });
    withClient(<BatteryChemistrySelect nodeId={KEY} canEdit={false} />);
    await waitFor(() => expect(screen.getByTestId('battery-chemistry').textContent).toMatch(/LiPo|battery_chemistry\.lipo$/));
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('renders nothing without a QueryClient', () => {
    const { container } = render(<BatteryChemistrySelect nodeId={KEY} canEdit />);
    expect(container.innerHTML).toBe('');
  });
});
