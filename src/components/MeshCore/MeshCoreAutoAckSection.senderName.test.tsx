/**
 * @vitest-environment jsdom
 *
 * MeshCoreAutoAckSection: "Send as" picker for channel replies (#6937).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';

vi.mock('react-i18next', async () => (await import('../../test/mockI18n')).createReactI18nextMock());
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ hasPermission: () => true }) }));
vi.mock('../ToastContainer', () => ({ useToast: () => ({ showToast: vi.fn() }) }));

const { csrfFetch, bar } = vi.hoisted(() => ({
  csrfFetch: vi.fn(),
  bar: { current: null as null | { hasChanges: boolean; onSave: () => Promise<void> } },
}));
vi.mock('../../hooks/useCsrfFetch', () => ({ useCsrfFetch: () => csrfFetch }));
vi.mock('../../hooks/useSaveBar', () => ({ useSaveBar: (o: typeof bar.current) => { bar.current = o; } }));

import { MeshCoreAutoAckSection } from './MeshCoreAutoAckSection';

const json = (body: unknown) => Promise.resolve({ ok: true, status: 200, json: async () => body });
const posted = () => JSON.parse(csrfFetch.mock.calls.find(([, init]) => init?.method === 'POST')![1].body as string);
const picker = () => document.getElementById('autoack-select') as HTMLSelectElement | null;

function mount(data: Record<string, unknown>) {
  csrfFetch.mockReset().mockImplementation((url: string) => {
    if (url.includes('/automation/autoack')) return json({ success: true, data });
    if (url.includes('/sender-names')) return json({ success: true, data: { enabled: true, allowedNames: ['Ack Bot'], firmwareSupported: true } });
    if (url.includes('/channels/all')) return json([]);
    return Promise.resolve({ ok: false, json: async () => ({}) });
  });
  render(<MeshCoreAutoAckSection baseUrl="" sourceId="s1" />);
}

describe('MeshCoreAutoAckSection: Send as (#6937)', () => {
  beforeEach(() => { bar.current = null; });

  it('picks a name, marks the section changed and saves it', async () => {
    mount({ enabled: true });
    await screen.findByRole('option', { name: 'Ack Bot' });
    expect(bar.current!.hasChanges).toBe(false);
    fireEvent.change(picker()!, { target: { value: 'Ack Bot' } });
    await waitFor(() => expect(bar.current!.hasChanges).toBe(true));
    await act(async () => { await bar.current!.onSave(); });
    expect(posted().senderName).toBe('Ack Bot');
  });

  it('shows the stored name and clears it to an empty string', async () => {
    mount({ enabled: true, senderName: 'Ack Bot' });
    await waitFor(() => expect(picker()?.value).toBe('Ack Bot'));
    fireEvent.change(picker()!, { target: { value: '' } });
    await act(async () => { await bar.current!.onSave(); });
    expect(posted().senderName).toBe('');
  });

  it('hides the picker when replies always go out as DMs', async () => {
    mount({ enabled: true, useDM: true, senderName: 'Ack Bot' });
    await waitFor(() => expect((document.getElementById('meshcoreAutoAckUseDM') as HTMLInputElement).checked).toBe(true));
    expect(picker()).toBeNull();
  });
});
