/**
 * The MeshCore packet Time column follows the user's 12/24-hour setting, like
 * the Meshtastic packet table (#6365).
 */
import { describe, it, expect } from 'vitest';
import { formatTime } from './meshcorePacketRows';

// 14:05:09.042 local time.
const ts = new Date(2026, 6, 21, 14, 5, 9, 42).getTime();

describe('meshcorePacketRows formatTime', () => {
  it('24-hour: HH:MM:SS.mmm', () => {
    expect(formatTime(ts, '24')).toBe('14:05:09.042');
  });

  it('12-hour: hh:MM:SS.mmm with AM/PM', () => {
    expect(formatTime(ts, '12')).toBe('02:05:09.042 PM');
  });

  it('to the second or the minute for a compact cell', () => {
    expect(formatTime(ts, '24', { precision: 'second' })).toBe('14:05:09');
    expect(formatTime(ts, '12', { precision: 'second' })).toBe('02:05:09 PM');
    expect(formatTime(ts, '24', { precision: 'minute' })).toBe('14:05');
    expect(formatTime(ts, '12', { precision: 'minute' })).toBe('02:05 PM');
  });
});
