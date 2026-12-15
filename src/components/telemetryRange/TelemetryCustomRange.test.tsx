/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import TelemetryCustomRange from './TelemetryCustomRange';
import { toDateInputValue } from '../../utils/telemetryCustomRange';

const DAY = 86_400_000;
// Dates inside the picker's min/max, or jsdom's form validation blocks submit.
const d = new Date();
const daysAgo = (n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() - n);

vi.mock('react-i18next', async () => {
  const { createReactI18nextMock } = await import('../../test/mockI18n');
  return createReactI18nextMock((key: string) => key);
});

describe('TelemetryCustomRange (#6829)', () => {
  const open = () => fireEvent.click(screen.getByRole('button', { name: 'telemetry.custom_range.button' }));
  const dates = () => screen.getAllByDisplayValue(/^\d{4}-\d{2}-\d{2}$/) as HTMLInputElement[];

  it('applies a picked window as whole local days', () => {
    const onChange = vi.fn();
    render(<TelemetryCustomRange value={null} onChange={onChange} maxDays={365} />);
    open();
    const [start, end] = dates();
    fireEvent.change(start, { target: { value: toDateInputValue(daysAgo(20).getTime()) } });
    fireEvent.change(end, { target: { value: toDateInputValue(daysAgo(14).getTime()) } });
    fireEvent.click(screen.getByRole('button', { name: 'telemetry.custom_range.apply' }));
    expect(onChange).toHaveBeenCalledWith({
      startMs: daysAgo(20).getTime(),
      endMs: daysAgo(13).getTime() - 1,
    });
    // The form closes once applied.
    expect(screen.queryByRole('button', { name: 'telemetry.custom_range.apply' })).toBeNull();
  });

  it('refuses an end before the start', () => {
    const onChange = vi.fn();
    render(<TelemetryCustomRange value={null} onChange={onChange} maxDays={365} />);
    open();
    const [start, end] = dates();
    fireEvent.change(start, { target: { value: toDateInputValue(daysAgo(5).getTime()) } });
    fireEvent.change(end, { target: { value: toDateInputValue(daysAgo(10).getTime()) } });
    fireEvent.click(screen.getByRole('button', { name: 'telemetry.custom_range.apply' }));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('telemetry.custom_range.invalid');
  });

  it('limits the pickable dates to the stored window and clears an active range', () => {
    const onChange = vi.fn();
    const value = { startMs: Date.now() - 3 * DAY, endMs: Date.now() };
    render(<TelemetryCustomRange value={value} onChange={onChange} maxDays={30} buttonClassName="btn" />);
    const toggle = screen.getByRole('button', { name: 'telemetry.custom_range.button' });
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(toggle).toHaveClass('btn', 'active');
    open();
    const [start] = dates();
    expect(start.min).toBeTruthy();
    expect(new Date(start.min).getTime()).toBeGreaterThan(Date.now() - 32 * DAY);
    fireEvent.click(screen.getByRole('button', { name: 'telemetry.custom_range.clear' }));
    expect(onChange).toHaveBeenCalledWith(null);
  });
});
