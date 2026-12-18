/**
 * @vitest-environment jsdom
 *
 * Clearing the home point (#6365) sends empty lat and lon, so the server
 * forgets the old home instead of keeping it and purging from it.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import AutoDeleteByDistanceSection from './AutoDeleteByDistanceSection';

const mockCsrfFetch = vi.fn();
vi.mock('../hooks/useCsrfFetch', () => ({ useCsrfFetch: () => mockCsrfFetch }));
vi.mock('./ToastContainer', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
const mockUseSaveBar = vi.fn();
vi.mock('../hooks/useSaveBar', () => ({ useSaveBar: (opts: unknown) => mockUseSaveBar(opts) }));
vi.mock('../contexts/SettingsContext', () => ({ useSettings: () => ({ distanceUnit: 'km' }) }));

const props = {
  enabled: true, intervalHours: 24, thresholdKm: 100, homeLat: 37.98, homeLon: 23.72, baseUrl: '',
  onEnabledChange: vi.fn(), onIntervalChange: vi.fn(), onThresholdChange: vi.fn(),
  onHomeLatChange: vi.fn(), onHomeLonChange: vi.fn(), action: 'delete' as const, onActionChange: vi.fn(),
};

describe('AutoDeleteByDistanceSection home point', () => {
  beforeEach(() => {
    mockCsrfFetch.mockReset().mockResolvedValue({ ok: true, json: async () => [] });
    mockUseSaveBar.mockReset();
  });

  it('a cleared home is saved as empty lat and lon', async () => {
    render(<AutoDeleteByDistanceSection {...props} />);
    for (const name of ['automation.distance_delete.latitude', 'automation.distance_delete.longitude']) {
      const input = screen.getByPlaceholderText(name);
      fireEvent.change(input, { target: { value: '' } });
      fireEvent.blur(input);
    }
    const { onSave, hasChanges } = mockUseSaveBar.mock.calls[mockUseSaveBar.mock.calls.length - 1][0];
    expect(hasChanges).toBe(true);
    await act(async () => { await onSave(); });

    const post = mockCsrfFetch.mock.calls.find(([url, init]) => String(url).startsWith('/api/settings') && init?.method === 'POST');
    expect(post).toBeDefined();
    expect(JSON.parse(post![1].body)).toMatchObject({ autoDeleteByDistanceLat: '', autoDeleteByDistanceLon: '' });
    expect(props.onHomeLatChange).toHaveBeenCalledWith(null);
    expect(props.onHomeLonChange).toHaveBeenCalledWith(null);
  });

  it('says a save waits one interval before the first run', () => {
    render(<AutoDeleteByDistanceSection {...props} />);
    expect(screen.getByText('automation.distance_delete.first_run_hint')).toBeInTheDocument();
  });
});
